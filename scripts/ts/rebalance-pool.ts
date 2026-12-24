/**
 * Keeps the TEST pools near the market price (TESTNET).
 *
 * Nobody trades TEST tokens for a living, so after the market moves these pools would keep an
 * old price, and every price guard would rightly refuse to buy there. On a live market
 * arbitrage does this job. Each round, for each venue and instrument, it compares the pool with
 * the registry's reference price and, when it is off by more than 0.5%, sells one side
 * into the pool through the SIDERIQ adapter until it is back.
 *
 * These are maintenance swaps with the operator's own TEST tokens. They are not trading
 * activity and must never be reported as volume. Without a fresh reference price nothing is done.
 *
 *   npm run pools [-- --once]        (also started by `npm run demo`)
 *   POOL_KEEPER=<cli identity, default sideriq-pools>  POLL_MS=<default 120000>
 *
 * The pool reserves are estimated from two quotes (x*y=k with a fixed fee), then the needed
 * input is computed and swapped.
 */
import { rpc } from "@stellar/stellar-sdk";
import { addr, cliKeypair, deployments, explorer, i128, sendAndWait, sym } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";

const d = deployments();
const once = process.argv.includes("--once");
const POLL_MS = Number(process.env.POLL_MS ?? 120_000);
const kp = cliKeypair(process.env.POOL_KEEPER ?? "sideriq-pools");
const k = new Keeper(kp, () => {});
const me = kp.publicKey();
const F = 0.997;
const OFF = 0.005;
const MAX_FEE_XLM = 30; // a call that has to renew contract TTL at high rent can cost far more (see contract-ttl.ts)
const POOLS = [
  ["soroswap_adapter", "TGOLD"], ["aquarius_adapter", "TGOLD"], ["test_amm", "TGOLD"],
  ["soroswap_adapter", "TSILVER"], ["aquarius_adapter", "TSILVER"],
  ["soroswap_adapter", "TEUR"], ["aquarius_adapter", "TEUR"],
  ["soroswap_adapter", "TBOND"], ["aquarius_adapter", "TBOND"],
].filter(([v]) => d[v]);
const log = (m: string) => console.log(`[pools ${new Date().toISOString().slice(11, 19)}] ${m}`);

async function quote(venue: string, tin: string, tout: string, amt: bigint) {
  return Number((await k.sim(d[venue], "quote_exact_in", [addr(tin), addr(tout), i128(amt)])).value);
}

/** reserves (7-dp units) of [asset, usd] estimated from two asset->usd quotes */
async function reserves(venue: string, asset: string): Promise<[number, number]> {
  const a1 = 1e6, a2 = 1e8;
  const [q1, q2] = await Promise.all([quote(venue, asset, d.testusd, BigInt(a1)), quote(venue, asset, d.testusd, BigInt(a2))]);
  const Y = (a1 - a2) / (a1 / q1 - a2 / q2);
  return [a1 * F * (Y / q1 - 1), Y];
}

async function swap(venue: string, tin: string, tout: string, amt: bigint) {
  const have = BigInt((await k.sim(tin, "balance", [addr(me)])).value as bigint);
  if (have < amt) {
    log(`${venue}: needs ${(Number(amt) / 1e7).toFixed(2)} but the keeper holds ${(Number(have) / 1e7).toFixed(2)}; moving the pool as far as that goes`);
    amt = have;
  }
  if (amt <= 0n) return null;
  const out = await quote(venue, tin, tout, amt);
  const s = await k.sim(d[venue], "swap_exact_in", [addr(me), addr(tin), addr(tout), i128(amt), i128(BigInt(Math.floor(out * 0.99))), addr(me)]);
  const ok = s.s as rpc.Api.SimulateTransactionSuccessResponse;
  const fee = Number(ok.minResourceFee) / 1e7;
  if (fee > MAX_FEE_XLM) throw new Error(`network fee ${fee.toFixed(0)} XLM is too high; run npm run ttl first`);
  const tx = rpc.assembleTransaction(s.tx, ok).build();
  tx.sign(kp);
  return (await sendAndWait(tx)).hash;
}

let quiet = 0;
async function round() {
  const refs = new Map<string, number>();
  for (const id of new Set(POOLS.map(([, t]) => t))) {
    const p = await k.sim(d.registry, "spot_price", [sym(id)]).catch(() => null);
    if (p) refs.set(id, Number((p.value as { price: bigint }).price) / 1e7);
  }
  let moved = 0;
  for (const [venue, id] of POOLS) {
    const target = refs.get(id);
    if (!target) continue; // no live price: leave the pool alone
    try {
      const asset = d[id.toLowerCase()];
      const [X, Y] = await reserves(venue, asset);
      const price = Y / X;
      if (Math.abs(price / target - 1) <= OFF) continue;
      const hash = price > target
        ? await swap(venue, asset, d.testusd, BigInt(Math.floor((Math.sqrt((X * Y) / target) - X) / F)))
        : await swap(venue, d.testusd, asset, BigInt(Math.floor((Math.sqrt(X * Y * target) - Y) / F)));
      moved++;
      log(`${id} on ${venue}: ${price.toFixed(4)} -> market ${target.toFixed(4)}${hash ? ` -> ${explorer(hash)}` : ""}`);
    } catch (e) {
      log(`${id} on ${venue}: ${(e as Error).message.slice(0, 200)}; retrying`);
    }
  }
  if (!moved && quiet++ % 30 === 0) log(refs.size ? `all pools within ${OFF * 100}% of the market` : "no live reference price, pools left alone");
}

log(`keeping test pools at the market price with ${me}`);
for (;;) {
  await round().catch((e) => log(`round failed: ${(e as Error).message}; retrying`));
  if (once) break;
  await new Promise((r) => setTimeout(r, POLL_MS));
}
