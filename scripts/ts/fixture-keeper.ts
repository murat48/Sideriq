/**
 * FIXTURE price keeper for the testnet demo.
 *
 * Posts XAU/USD prices to both fixture oracles once per resolution
 * (300 s). These are FIXTURE inputs controlled by the deployer key, NOT market
 * data. The default is a fixed base with a small deterministic wiggle; the
 * two feeds differ slightly so the median/deviation guard has something to
 * do. Override the base with FIXTURE_XAU (e.g. FIXTURE_XAU=3912.5).
 *
 *   node --experimental-strip-types scripts/ts/fixture-keeper.ts          # loop
 *   node --experimental-strip-types scripts/ts/fixture-keeper.ts --once   # single post
 */
import { buildTx, cliKeypair, deployments, enumVal, invokeOp, sendAndWait, server, sym, u64 } from "./lib.ts";
import { nativeToScVal } from "@stellar/stellar-sdk";

const d = deployments();
const admin = cliKeypair(process.env.FIXTURE_ADMIN ?? "sideriq-deployer");
const RES = 300;
const base = Math.round(Number(process.env.FIXTURE_XAU ?? "3910") * 100); // cents
const once = process.argv.includes("--once");
const E14 = 10n ** 12n; // cents -> 14 dp

async function post() {
  const ledgerTs = await latestCloseTime();
  const ts = Math.floor(ledgerTs / RES) * RES;
  const step = ts / RES;
  const wiggle = Math.round(Math.sin(step / 3) * 600); // ±$6.00, deterministic per slot
  const prices = [base + wiggle, base + wiggle + 150]; // feed B is $1.50 higher
  for (const [i, oracle] of [d.fixture_oracle_a, d.fixture_oracle_b].entries()) {
    const op = invokeOp(oracle, "set_price", [enumVal("Other", sym("XAU")), nativeToScVal(BigInt(prices[i]) * E14, { type: "i128" }), u64(ts)]);
    const tx = await buildTx(admin, op);
    const sim = await server.simulateTransaction(tx);
    if ("error" in sim) throw new Error(String(sim.error).split("\n")[0]);
    const { rpc } = await import("@stellar/stellar-sdk");
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(admin);
    await sendAndWait(prepared);
  }
  console.log(`${new Date(ts * 1000).toISOString()}  FIXTURE XAU  A=${(prices[0] / 100).toFixed(2)}  B=${(prices[1] / 100).toFixed(2)}`);
}

async function latestCloseTime(): Promise<number> {
  const l = await server.getLatestLedger();
  const r = await fetch((server as unknown as { serverURL: { toString(): string } }).serverURL.toString(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLedgers", params: { startLedger: l.sequence, pagination: { limit: 1 } } }),
  }).then((x) => x.json());
  return Number(r.result?.ledgers?.[0]?.ledgerCloseTime ?? Math.floor(Date.now() / 1000) - 10);
}

await post();
if (!once) {
  for (;;) {
    const now = Math.floor(Date.now() / 1000);
    const next = (Math.floor(now / RES) + 1) * RES + 15;
    await new Promise((r) => setTimeout(r, (next - now) * 1000));
    try {
      await post();
    } catch (e) {
      console.error("post failed:", (e as Error).message);
    }
  }
}
