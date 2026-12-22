/**
 * SIDERIQ price relay for TSILVER (testnet).
 *
 * No on-chain oracle on Stellar testnet publishes silver (Reflector FX, Reflector
 * CEX/DEX and DIA list no XAG), so this script fetches the public XAG/USD spot
 * price from gold-api.com (no API key) and posts it to the relay_oracle contract
 * once per resolution (300 s). The value is market data, but it is relayed by a
 * single operator key (sideriq-deployer): its integrity rests on that key. This
 * is not a decentralized oracle; README "Silver price (TSILVER)" documents it.
 *
 * Checks before posting (any failure: skip this slot, keep the last record):
 *   - the source answered with symbol XAG, currency USD and a positive price;
 *   - the source's updatedAt is at most RELAY_MAX_SOURCE_AGE seconds old (900);
 *     on weekends the metals market is closed and the feed goes stale like
 *     Reflector FX does;
 *   - the move from the last on-chain record is under RELAY_MAX_MOVE_BPS (500).
 *     The contract itself also rejects steps over its max_step_bps (1000).
 *
 *   node --experimental-strip-types scripts/ts/price-relay.ts          # loop
 *   node --experimental-strip-types scripts/ts/price-relay.ts --once   # single post
 */
import { rpc, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { buildTx, cliKeypair, deployments, enumVal, invokeOp, sendAndWait, server, sym, u64 } from "./lib.ts";

const SOURCE_URL = "https://api.gold-api.com/price/XAG";
const RES = 300;
const MAX_AGE = Number(process.env.RELAY_MAX_SOURCE_AGE ?? "900");
const MAX_MOVE_BPS = Number(process.env.RELAY_MAX_MOVE_BPS ?? "500");
const E14 = 10n ** 14n;
const once = process.argv.includes("--once");

const d = deployments();
const oracle = d.relay_oracle_xag;
if (!oracle) throw new Error("relay_oracle_xag missing from deployments; run scripts/relay-silver.sh first");
const admin = cliKeypair(process.env.RELAY_ADMIN ?? "sideriq-deployer");
const XAG = enumVal("Other", sym("XAG"));

async function fetchSource(): Promise<{ price: number; at: number }> {
  const r = await fetch(SOURCE_URL, { headers: { accept: "application/json", "user-agent": "sideriq-price-relay" }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`source HTTP ${r.status}`);
  const j = (await r.json()) as { symbol?: string; currency?: string; price?: number; updatedAt?: string };
  if (j.symbol !== "XAG" || j.currency !== "USD") throw new Error(`unexpected source payload ${JSON.stringify(j).slice(0, 120)}`);
  const price = Number(j.price);
  const at = Math.floor(Date.parse(String(j.updatedAt)) / 1000);
  if (!(price > 0) || !Number.isFinite(at)) throw new Error("source price or time invalid");
  return { price, at };
}

async function lastOnChain(): Promise<{ price: bigint; timestamp: number } | null> {
  const sim = await server.simulateTransaction(await buildTx(admin, invokeOp(oracle, "lastprice", [XAG])));
  if ("error" in sim) throw new Error(String(sim.error).split("\n")[0]);
  const v = scValToNative((sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval);
  return v ? { price: BigInt(v.price), timestamp: Number(v.timestamp) } : null;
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

async function post() {
  const src = await fetchSource();
  const ts = Math.floor((await latestCloseTime()) / RES) * RES;
  const stamp = new Date(ts * 1000).toISOString();
  const age = Math.floor(Date.now() / 1000) - src.at;
  if (age > MAX_AGE) {
    console.log(`${stamp}  RELAY  skip: source is ${age}s old (market closed?), last record kept`);
    return;
  }
  // 14 dp, integer math: price is a decimal from JSON, round to 6 dp first
  const price = BigInt(Math.round(src.price * 1e6)) * (E14 / 1_000_000n);
  const last = await lastOnChain();
  if (last && ts <= last.timestamp) {
    console.log(`${stamp}  RELAY  skip: slot already recorded`);
    return;
  }
  if (last) {
    const diff = price > last.price ? price - last.price : last.price - price;
    if (diff * 10_000n > last.price * BigInt(MAX_MOVE_BPS)) {
      console.error(`${stamp}  RELAY  skip: move ${Number((diff * 10_000n) / last.price)} bps exceeds ${MAX_MOVE_BPS} bps; check the source`);
      return;
    }
  }
  const tx = await buildTx(admin, invokeOp(oracle, "set_price", [XAG, nativeToScVal(price, { type: "i128" }), u64(ts)]));
  const sim = await server.simulateTransaction(tx);
  if ("error" in sim) throw new Error(String(sim.error).split("\n")[0]);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(admin);
  await sendAndWait(prepared);
  console.log(`${stamp}  RELAY  XAG/USD ${src.price} (gold-api.com, ${age}s old)`);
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
      console.error("relay failed:", (e as Error).message);
    }
  }
}
