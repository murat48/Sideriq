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
 * The swap itself is in pool.ts.
 */
import { cliKeypair, deployments, explorer, sym } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";
import { movePool } from "./pool.ts";

const d = deployments();
const once = process.argv.includes("--once");
const POLL_MS = Number(process.env.POLL_MS ?? 120_000);
const kp = cliKeypair(process.env.POOL_KEEPER ?? "sideriq-pools");
const k = new Keeper(kp, () => {});
const me = kp.publicKey();
const OFF = 0.005;
const POOLS = [
  ["soroswap_adapter", "TGOLD"], ["aquarius_adapter", "TGOLD"], ["test_amm", "TGOLD"],
  ["soroswap_adapter", "TSILVER"], ["aquarius_adapter", "TSILVER"],
  ["soroswap_adapter", "TEUR"], ["aquarius_adapter", "TEUR"],
  ["soroswap_adapter", "TBOND"], ["aquarius_adapter", "TBOND"],
].filter(([v]) => d[v]);
const log = (m: string) => console.log(`[pools ${new Date().toISOString().slice(11, 19)}] ${m}`);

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
      const r = await movePool(k, venue, id, target, OFF, log);
      if (!r) continue;
      moved++;
      log(`${id} on ${venue}: ${r.price.toFixed(4)} -> market ${target.toFixed(4)}${r.hash ? ` -> ${explorer(r.hash)}` : ""}`);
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
