/**
 * End-to-end check of "buy gold, sell it at the target, buy the bond token with the money" on testnet, with the
 * `sideriq-user` identity: one signature creates the plan; the order bot's own rounds (run here, so no bot is
 * needed) make the purchase and, once the target is reached, the switch.
 *
 *   npm run plan:switch [-- --product TGOLD --then TBOND --target-bps 1]
 * The target is set very low on purpose so that a small price move reaches it; a real plan uses 5% or 10%.
 */
import assert from "node:assert/strict";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { planTerms } from "../../packages/sdk/src/plan.ts";
import { addr, cliKeypair, deployments, evidence, explorer, i128, sendAndWait, struct, sym, u64 } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";
import { planRound } from "./plans.ts";
import { switchRound } from "./switches.ts";

const arg = (n: string, f: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const d = deployments();
const k = new Keeper(cliKeypair("sideriq-user"), () => {});
const me = k.kp.publicKey();
const u32 = (v: number) => xdr.ScVal.scvU32(v);
const product = arg("product", "TGOLD"), then = arg("then", "TBOND"), target = Number(arg("target-bps", "1"));
const n = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const bal = async (id: string) => BigInt((await k.sim(d[id.toLowerCase()], "balance", [addr(me)])).value as bigint);
const ctx = {
  k, log: (m: string) => console.log("  " + m), maxFee: 30,
  venuesFor: (instrument: string) => ["soroswap_adapter", "aquarius_adapter", ...(instrument === "TGOLD" ? ["test_amm"] : [])].filter((v) => d[v]),
  send: async (s: Awaited<ReturnType<Keeper["sim"]>>) => {
    const a = rpc.assembleTransaction(s.tx, s.s as rpc.Api.SimulateTransactionSuccessResponse).build();
    a.sign(k.kp);
    return (await sendAndWait(a)).hash;
  },
};

const t = planTerms({ instrument: product, level: 0, daily: 500_000_000n, runs: 1, interval: 60, takeProfitBps: target, thenBuy: then });
const [usd0, bond0] = await Promise.all([bal("testusd"), bal(then)]);
const made = await k.send(d.auto_buy, "create", [addr(me), sym(product), struct({
  daily: i128(t.daily), runs: u32(t.runs), interval: u64(t.interval), min_strike_bps: u32(t.min_strike_bps), max_premium_bps: u32(t.max_premium_bps),
  term_min: u64(t.term_min), term_max: u64(t.term_max), max_dev_bps: u32(t.max_dev_bps), max_price: i128(t.max_price), take_profit_bps: u32(t.take_profit_bps),
  then_buy: sym(then),
})]);
const id = BigInt(made.value as bigint);
console.log(`plan #${id}: 50 TESTUSD of ${product}, then ${then} at +${target / 100}% -> ${explorer(made.hash)}`);
const end = Date.now() + 150_000;
type Run = Record<string, bigint>;
type Switch = { owner: string; status: [string]; usd: bigint; fee: bigint; received: bigint; terms: { amount: bigint; trigger: bigint } };
let run: Run | undefined, o: Switch | undefined;
while (Date.now() < end && o?.status[0] !== "Done") {
  await new Promise((r) => setTimeout(r, 5000));
  if (!run) {
    await planRound(ctx);
    run = ((await k.sim(d.auto_buy, "runs", [u64(id), u32(0), u32(1)])).value as Run[])[0];
    continue;
  }
  await switchRound(ctx);
  o = (await k.sim(d.auto_switch, "order", [u64(run.order)])).value as Switch;
}
assert.ok(run, "nothing was bought");
assert.ok(o, "no switch order");
assert.ok(o.owner === me && o.terms.amount === run.received);
console.log(`  bought ${n(run.received)} ${product} for ${n(run.spent)} TESTUSD; switch #${run.order} at ${n(o.terms.trigger)}: ${o.status[0]}`);
if (o.status[0] !== "Done") {
  console.log("  the target was not reached in time; the order keeps waiting for its price");
  process.exit(2);
}
const [usd1, bond1] = await Promise.all([bal("testusd"), bal(then)]);
assert.equal(bond1 - bond0, o.received);
assert.equal(usd0 - usd1, run.spent);
for (const [c, args] of [[d.auto_buy, []], [d.auto_switch, [addr(d[product.toLowerCase()])]], [d.auto_switch, [addr(d.testusd)]]] as [string, xdr.ScVal[]][]) {
  const [have, owed] = (await k.sim(c, "solvency", args)).value as [bigint, bigint];
  assert.ok(have >= owed);
}
evidence({ key: "plan_then_buy", summary: `Plan #${id}: with one signature by the user, the bot bought ${n(run.received)} ${product} with its put, then sold it at the target and bought ${n(o.received)} ${then} with the money in one transaction. The target was set to +${target / 100}% on purpose${arg("note", "") && `; ${arg("note", "")}`}`, plan: String(id), create_tx: made.hash, switch_order: String(run.order), spent: n(run.spent), sold_for: n(o.usd), fee: n(o.fee), received: n(o.received) });
console.log(`  sold for ${n(o.usd)} TESTUSD, received ${n(o.received)} ${then}`);
