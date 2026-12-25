/**
 * End-to-end check of auto-buy plans on testnet, with the `sideriq-user` identity: creates a plan,
 * waits for the order bot to make its buys, checks every buy against the signed terms and the
 * contract's books, and stops a second plan to get the deposit back.
 * The 60-second interval is a test setting; a real plan buys once a day.
 *
 *   node --experimental-strip-types scripts/ts/plan-demo.ts [--product TGOLD] [--level 0] [--runs 2]
 * Needs the order bot running (npm run orders, or npm run demo).
 */
import assert from "node:assert/strict";
import { xdr } from "@stellar/stellar-sdk";
import { planFloor, planTerms, type PlanTerms } from "../../packages/sdk/src/plan.ts";
import { addr, cliKeypair, deployments, evidence, explorer, i128, struct, sym, u64 } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";

const arg = (n: string, f: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const d = deployments();
const k = new Keeper(cliKeypair("sideriq-user"), () => {});
const me = k.kp.publicKey();
const u32 = (v: number) => xdr.ScVal.scvU32(v);
const product = arg("product", "TGOLD"), runs = Number(arg("runs", "2"));
const usd = (v: bigint) => (Number(v) / 1e7).toFixed(4);

const termsVal = (t: PlanTerms) => struct({
  daily: i128(t.daily), runs: u32(t.runs), interval: u64(t.interval), min_strike_bps: u32(t.min_strike_bps), max_premium_bps: u32(t.max_premium_bps),
  term_min: u64(t.term_min), term_max: u64(t.term_max), max_dev_bps: u32(t.max_dev_bps), max_price: i128(t.max_price), take_profit_bps: u32(t.take_profit_bps),
  then_buy: t.then_buy ? sym(t.then_buy) : xdr.ScVal.scvVoid(),
});
const create = (t: PlanTerms) => k.send(d.auto_buy, "create", [addr(me), sym(product), termsVal(t)]);
const books = async () => (await k.sim(d.auto_buy, "solvency", [])).value as [bigint, bigint];

const t = planTerms({ instrument: product, level: Number(arg("level", "0")), daily: 500_000_000n, runs, interval: 60, takeProfitBps: 500 });
const made = await create(t);
const id = BigInt(made.value as bigint);
console.log(`plan #${id}: ${runs} x 50 TESTUSD of ${product}, worst case ${usd(planFloor(t))} a day -> ${explorer(made.hash)}`);
const end = Date.now() + 240_000;
let plan: { runs_done: number; status: [string]; remaining: bigint };
for (;;) {
  plan = (await k.sim(d.auto_buy, "plan", [u64(id)])).value as typeof plan;
  if (plan.status[0] !== "Active") break;
  if (Date.now() > end) throw new Error(`only ${plan.runs_done} of ${runs} buys after 4 minutes; is the order bot running?`);
  await new Promise((r) => setTimeout(r, 5000));
}
const done = (await k.sim(d.auto_buy, "runs", [u64(id), u32(0), u32(50)])).value as Record<string, bigint>[];
assert.equal(done.length, runs);
for (const r of done) {
  const pos = (await k.sim(d.options_market, "position", [u64(r.position)])).value as { owner: string; qty: bigint };
  const o = (await k.sim(d.order_engine, "order", [u64(r.order)])).value as { owner: string; escrow_amount: bigint; kind: [string, bigint, bigint] };
  assert.ok(pos.owner === me && pos.qty === r.received && o.owner === me && o.escrow_amount === r.received);
  assert.ok(r.fee > 0n && r.spent <= t.daily && (r.received * r.strike) / 10_000_000n >= planFloor(t));
  console.log(`  ${usd(r.spent)} (guarantee ${usd(r.premium)}, fee ${usd(r.fee)}) -> ${usd(r.received)} ${product}, at least ${usd((r.received * r.strike) / 10_000_000n)}, sells at ${usd(o.kind[2])}`);
}
const second = await create({ ...t, interval: 86_400, runs: 1, max_price: 1n }); // a price nobody sells at: it can only wait
const stopped = await k.send(d.auto_buy, "stop", [u64(second.value as bigint)]);
assert.equal(BigInt(stopped.value as bigint), t.daily);
const [have, owed] = await books();
assert.ok(have >= owed);
evidence({ key: "auto_buy_plan", summary: `Auto-buy plan #${id}: one signature, then the order bot bought ${product} ${runs} times for at most 50 TESTUSD each, every purchase with its own put and take-profit order owned by the user. A second plan was stopped and returned its whole deposit`, plan: String(id), product, create_tx: made.hash, buys: done.map((r) => ({ spent: usd(r.spent), premium: usd(r.premium), fee: usd(r.fee), received: usd(r.received), strike: usd(r.strike), position: String(r.position), sell_order: String(r.order) })), stop_tx: stopped.hash, books: [usd(have), usd(owed)] });
console.log(`stop returned ${usd(t.daily)}; contract holds ${usd(have)} and owes ${usd(owed)} -> ${explorer(stopped.hash)}`);
