/**
 * End-to-end check of switch orders on testnet, with the `sideriq-user` identity: a switch whose price is
 * already reached (the order bot must execute it), and one that can only wait and is cancelled.
 *
 *   npm run switch:test [-- --from TGOLD --to TBOND --amount 0.01]
 * Needs the order bot running (npm run orders, or npm run demo).
 */
import assert from "node:assert/strict";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { addr, cliKeypair, deployments, evidence, explorer, i128, struct, sym, u64 } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";

const arg = (n: string, f: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const d = deployments();
const k = new Keeper(cliKeypair("sideriq-user"), () => {});
const me = k.kp.publicKey();
const from = arg("from", "TGOLD"), to = arg("to", "TBOND");
const amount = BigInt(Math.round(Number(arg("amount", "0.01")) * 1e7));
const n = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const bal = async (id: string) => BigInt((await k.sim(d[id.toLowerCase()], "balance", [addr(me)])).value as bigint);
const spot = async (id: string) => BigInt(((await k.sim(d.registry, "spot_price", [sym(id)])).value as { price: bigint }).price);
const create = (trigger: bigint) => k.send(d.auto_switch, "create", [addr(me), struct({
  from: sym(from), to: sym(to), amount: i128(amount), trigger: i128(trigger), above: nativeToScVal(true),
  max_slip_bps: xdr.ScVal.scvU32(150), deadline: u64(Math.floor(Date.now() / 1000) + 86_400),
})]);

const [price, priceTo, before, beforeTo] = await Promise.all([spot(from), spot(to), bal(from), bal(to)]);
const made = await create(price - price / 100n); // already reached
const id = BigInt(made.value as bigint);
console.log(`switch #${id}: ${n(amount)} ${from} (at ${n(price)}) into ${to} (at ${n(priceTo)}) -> ${explorer(made.hash)}`);
const end = Date.now() + 180_000;
let o: { status: [string]; usd: bigint; fee: bigint; received: bigint };
for (;;) {
  o = (await k.sim(d.auto_switch, "order", [u64(id)])).value as typeof o;
  if (o.status[0] !== "Open") break;
  if (Date.now() > end) throw new Error("not executed after 3 minutes; is the order bot running?");
  await new Promise((r) => setTimeout(r, 4000));
}
assert.equal(o.status[0], "Done");
assert.equal(o.fee, (o.usd * 20n) / 10_000n);
assert.equal((await bal(to)) - beforeTo, o.received);
console.log(`  sold for ${n(o.usd)} TESTUSD (fee ${n(o.fee)}), received ${n(o.received)} ${to} (${((Number(o.received) * Number(priceTo)) / (Number(amount) * Number(price)) * 100).toFixed(2)}% of the reference value)`);

const second = await create(price * 2n);
const back = await k.send(d.auto_switch, "cancel", [u64(second.value as bigint)]);
assert.equal(BigInt(back.value as bigint), amount);
assert.equal(before - (await bal(from)), amount);
const [have, owed] = (await k.sim(d.auto_switch, "solvency", [addr(d[from.toLowerCase()])])).value as [bigint, bigint];
assert.ok(have >= owed);
evidence({ key: "auto_switch", summary: `Switch order #${id}: one signature, then the order bot sold ${n(amount)} ${from} and bought ${to} with the money in one transaction. A second order was cancelled and returned its deposit`, order: String(id), create_tx: made.hash, usd: n(o.usd), fee: n(o.fee), received: n(o.received), cancel_tx: back.hash, books: [n(have), n(owed)] });
console.log(`cancel returned ${n(amount)} ${from}; contract holds ${n(have)} and owes ${n(owed)} -> ${explorer(back.hash)}`);
