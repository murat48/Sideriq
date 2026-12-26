/**
 * Always-on Stellar-side keeper for cross-chain intents (TESTNET).
 *
 * Follows the SIDERIQ gateway's contract events on Stellar RPC
 * (intent_received, intent_funded, ack_sent) and drives every intent to its
 * final ACK with keeper-core's `advance`: fund (message-only), execute on the
 * best venue, expire past the deadline, send the ACK back over LayerZero.
 * Nobody has to run anything per order.
 *
 * Orders whose LayerZero message was verified but not executed on Stellar (the default executor's
 * budget was too small) are delivered by this keeper too: lz-executor.ts, checked every minute.
 *
 * Restart-safe: on start it rescans the RPC's event window (about 7 days),
 * and ACKs already sent are read back from ack_sent events, so an ACK is
 * never sent twice for the same final status.
 *
 *   npm run keeper:watch        (also started by `npm run demo`)
 *   KEEPER=<cli identity>  POLL_MS=<ms, default 10000>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scValToNative } from "@stellar/stellar-sdk";
import { ROOT, cliKeypair, deployments, retryRead, server } from "./lib.ts";
import { ACK, Keeper, VENUES } from "./keeper-core.ts";
import { rescueRound } from "./lz-executor.ts";

const d = deployments();
const POLL_MS = Number(process.env.POLL_MS ?? 10_000);
const MAX_FAILS = 30; // consecutive errors before an intent is set aside (logged)
// the same status line (e.g. "no matching offer yet") is printed at most every 5 minutes
const lastLine = new Map<string, number>();
const log = (m: string) => {
  const now = Date.now();
  if (now - (lastLine.get(m) ?? 0) < 300_000) return;
  lastLine.set(m, now);
  console.log(`[keeper ${new Date().toISOString().slice(11, 19)}] ${m}`);
};
const k = new Keeper(cliKeypair(process.env.KEEPER ?? "sideriq-keeper"), log);

const pending = new Set<string>(); // order ids (hex) seen and not finished
const acked = new Set<string>(); // "<orderHex>:<status>" ACKs already sent
const done = new Set<string>();
const fails = new Map<string, number>();
const short = (h: string) => `0x${h.slice(0, 10)}…`;

const filters = [{ type: "contract" as const, contractIds: [d.gateway] }];
let cursor: string | undefined;
let started = false;

/** Read gateway events from the cursor (or the start of the RPC window) up to the tip. */
async function readEvents() {
  let req: Parameters<typeof server.getEvents>[0] = cursor
    ? { cursor, filters, limit: 200 }
    : { startLedger: (await retryRead(() => server.getHealth())).oldestLedger, filters, limit: 200 };
  for (let page = 0; page < 200; page++) {
    const r = await retryRead(() => server.getEvents(req));
    for (const e of r.events) {
      const name = scValToNative(e.topic[0]) as string;
      const id = e.topic[1] ? Buffer.from(scValToNative(e.topic[1]) as Uint8Array).toString("hex") : "";
      if (id.length !== 64) continue;
      if (name === "intent_received" || name === "intent_funded") {
        if (!done.has(id) && !pending.has(id)) {
          pending.add(id);
          if (started) log(`new intent ${short(id)} (${name})`);
        }
      } else if (name === "ack_sent") {
        const status = Number((scValToNative(e.value) as { status: number }).status);
        acked.add(`${id}:${status}`);
        if (status === ACK.EXECUTED || status === ACK.CANCELLED) {
          pending.delete(id);
          done.add(id);
        }
      }
    }
    cursor = r.cursor;
    const reached = Number(BigInt(r.cursor.split("-")[0]) >> 32n);
    if (r.events.length < 200 && reached >= r.latestLedger - 1) return;
    req = { cursor: r.cursor, filters, limit: 200 };
  }
}

async function tick() {
  await readEvents();
  for (const id of [...pending]) {
    if ((fails.get(id) ?? 0) >= MAX_FAILS) continue;
    try {
      if (await k.advance(id, acked)) {
        pending.delete(id);
        done.add(id);
        log(`intent ${short(id)} finished`);
      }
      fails.delete(id);
    } catch (e) {
      const n = (fails.get(id) ?? 0) + 1;
      fails.set(id, n);
      log(`intent ${short(id)}: ${(e as Error).message}${n >= MAX_FAILS ? " (giving up after repeated errors; restart the keeper to retry)" : ""}`);
    }
  }
}

const bal = await server.getAccount(k.kp.publicKey()).then(() => "ok").catch(() => "MISSING");
log(`watching gateway ${d.gateway} as ${k.kp.publicKey()} (account ${bal}); venues: ${VENUES.join(", ")}; poll ${POLL_MS / 1000}s`);
await readEvents();
started = true;
log(`${done.size} intents already finished, ${pending.size} to check`);

const oft = (JSON.parse(readFileSync(join(ROOT, "deployments", "arbitrum-sepolia.json"), "utf8")) as { testusd_oft?: string }).testusd_oft;
let nextRescue = 0;
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => ((stopping = true), process.exit(0)));
while (!stopping) {
  try {
    await tick();
  } catch (e) {
    log(`RPC error: ${(e as Error).message}; retrying`);
  }
  if (oft && Date.now() > nextRescue) {
    nextRescue = Date.now() + 60_000;
    await rescueRound(k, oft, log).catch((e) => log(`delivery check failed: ${(e as Error).message}; retrying`));
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
