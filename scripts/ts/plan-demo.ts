/**
 * End-to-end check of auto-buy plans on testnet, with the `sideriq-user` identity: creates a plan,
 * makes its buys with the order bot's own rounds (no bot needed), checks every buy against the signed terms and the
 * contract's books, and stops a second plan to get the deposit back.
 * The 60-second interval is a test setting; a real plan buys once a day.
 *
 *   node --experimental-strip-types scripts/ts/plan-demo.ts [--product TGOLD] [--level none] [--runs 2]
 * `--level 0`, 1 or 2 is a plan with a guarantee; the default has none.
 */
import assert from "node:assert/strict";
import { xdr } from "@stellar/stellar-sdk";
import { planFloor, planSpend, planTerms, type PlanTerms } from "../../packages/sdk/src/plan.ts";
import { addr, cliKeypair, deployments, evidence, explorer, sym, u64 } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";
import { planRound, termsVal, testCtx } from "./plans.ts";

const arg = (n: string, f: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const d = deployments();
const k = new Keeper(cliKeypair("sideriq-user"), () => {});
const me = k.kp.publicKey();
const bot = new Keeper(cliKeypair(process.env.ORDER_BOT ?? "sideriq-orders"), () => {}); // sends the purchases; the user signs only the plan
const u32 = (v: number) => xdr.ScVal.scvU32(v);
const product = arg("product", "TGOLD"), runs = Number(arg("runs", "2"));
const usd = (v: bigint) => (Number(v) / 1e7).toFixed(4);

const create = (t: PlanTerms) => k.send(d.auto_buy, "create", [addr(me), sym(product), termsVal(t)]);
const books = async () => (await k.sim(d.auto_buy, "solvency", [])).value as [bigint, bigint];

const level = arg("level", "none"), put = level !== "none";
const t = planTerms({ instrument: product, level: put ? Number(level) : null, daily: 500_000_000n, runs, interval: 60, takeProfitBps: 500 });
const made = await create(t);
const id = BigInt(made.value as bigint);
console.log(`plan #${id}: ${runs} x 50 TESTUSD of ${product}${put ? `, worst case ${usd(planFloor(t))} a day` : ", no guarantee"} -> ${explorer(made.hash)}`);
const end = Date.now() + 240_000;
let plan: { runs_done: number; status: [string]; remaining: bigint };
for (;;) {
  plan = (await k.sim(d.auto_buy, "plan", [u64(id)])).value as typeof plan;
  if (plan.status[0] !== "Active") break;
  if (Date.now() > end) throw new Error(`only ${plan.runs_done} of ${runs} buys after 4 minutes`);
  await new Promise((r) => setTimeout(r, 5000));
  await planRound(testCtx(bot));
}
const done = (await k.sim(d.auto_buy, "runs", [u64(id), u32(0), u32(50)])).value as Record<string, bigint>[];
assert.equal(done.length, runs);
for (const r of done) {
  const o = (await k.sim(d.order_engine, "order", [u64(r.order)])).value as { owner: string; escrow_amount: bigint; kind: [string, bigint, bigint]; deadline: bigint };
  assert.ok(o.owner === me && o.escrow_amount === r.received && r.fee > 0n && r.spent <= t.daily);
  const least = (r.received * r.strike) / 10_000_000n;
  if (put) {
    const pos = (await k.sim(d.options_market, "position", [u64(r.position)])).value as { owner: string; qty: bigint };
    assert.ok(pos.owner === me && pos.qty === r.received && least >= planFloor(t));
  } else {
    assert.ok(r.position === 0n && r.premium === 0n && r.expiry === 0n && r.spent === planSpend(t.daily) + r.fee);
    assert.equal(o.deadline, r.at + BigInt(t.term_max));
  }
  console.log(`  ${usd(r.spent)} (${put ? `guarantee ${usd(r.premium)}, ` : ""}fee ${usd(r.fee)}) -> ${usd(r.received)} ${product}${put ? `, at least ${usd(least)}` : ""}, sells at ${usd(o.kind[2])}`);
}
const second = await create({ ...t, interval: 86_400, runs: 1, max_price: 1n }); // a price nobody sells at: it can only wait
const stopped = await k.send(d.auto_buy, "stop", [u64(second.value as bigint)]);
assert.equal(BigInt(stopped.value as bigint), t.daily);
const [have, owed] = await books();
assert.ok(have >= owed);
evidence({ key: put ? "auto_buy_plan" : "plan_no_guarantee", summary: `Auto-buy plan #${id}: one signature, then the order bot bought ${product} ${runs} times for at most 50 TESTUSD each, ${put ? "every purchase with its own put and" : "without a guarantee, every purchase with its own"} take-profit order owned by the user. A second plan was stopped and returned its whole deposit`, plan: String(id), product, create_tx: made.hash, buys: done.map((r) => ({ spent: usd(r.spent), premium: usd(r.premium), fee: usd(r.fee), received: usd(r.received), strike: usd(r.strike), position: String(r.position), sell_order: String(r.order) })), stop_tx: stopped.hash, books: [usd(have), usd(owed)] });
console.log(`stop returned ${usd(t.daily)}; contract holds ${usd(have)} and owes ${usd(owed)} -> ${explorer(stopped.hash)}`);
