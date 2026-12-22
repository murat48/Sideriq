/**
 * Move a constant-product TEST pool to a target price by selling one side into it
 * through the SIDERIQ adapter (Soroswap or Aquarius). Used after an instrument's
 * price source changes, so the deployer-seeded TEST liquidity quotes near the
 * oracle again. Only the deployer's own TEST tokens are used.
 *
 *   node --experimental-strip-types scripts/ts/rebalance-pool.ts <adapter-key> <asset-token-key> <target-usd>
 *   e.g. ... rebalance-pool.ts soroswap_adapter tsilver 41.3
 *
 * The pool reserves are estimated from two quotes (x*y=k with a fixed fee), then
 * the needed input is computed and swapped; two rounds to converge.
 */
import { rpc, scValToNative } from "@stellar/stellar-sdk";
import { addr, buildTx, cliKeypair, deployments, i128, invokeOp, sendAndWait, server } from "./lib.ts";

const [adapterKey, tokenKey, targetStr] = process.argv.slice(2);
if (!adapterKey || !tokenKey || !targetStr) throw new Error("usage: rebalance-pool.ts <adapter-key> <token-key> <target-usd>");
const d = deployments();
const adapter = d[adapterKey];
const asset = d[tokenKey];
const usd = d.testusd;
const target = Number(targetStr);
const dep = cliKeypair("sideriq-deployer");
const F = 0.997;

async function view(fn: string, args: Parameters<typeof invokeOp>[2]) {
  const sim = await server.simulateTransaction(await buildTx(dep, invokeOp(adapter, fn, args)));
  if ("error" in sim) throw new Error(`${fn}: ${String(sim.error).split("\n")[0]}`);
  return scValToNative((sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval);
}
const quote = async (tin: string, tout: string, amt: bigint) => Number(await view("quote_exact_in", [addr(tin), addr(tout), i128(amt)]));

/** reserves (in 7-dp units) of [asset, usd] estimated from two asset->usd quotes */
async function reserves(): Promise<[number, number]> {
  const a1 = 1e5, a2 = 1e7; // 0.01 and 1 unit
  const q1 = await quote(asset, usd, BigInt(a1));
  const q2 = await quote(asset, usd, BigInt(a2));
  const Y = (a1 - a2) / (a1 / q1 - a2 / q2);
  const X = a1 * F * (Y / q1 - 1);
  return [X, Y];
}

async function swap(tin: string, tout: string, amt: bigint) {
  const me = dep.publicKey();
  const out = await quote(tin, tout, amt);
  const op = invokeOp(adapter, "swap_exact_in", [addr(me), addr(tin), addr(tout), i128(amt), i128(BigInt(Math.floor(out * 0.99))), addr(me)]);
  const tx = await buildTx(dep, op);
  const sim = await server.simulateTransaction(tx);
  if ("error" in sim) throw new Error(`swap: ${String(sim.error).split("\n")[0]}`);
  // a call that has to renew contract TTL at high testnet rent can cost thousands of XLM (see contract-ttl.ts)
  const fee = Number((sim as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee) / 1e7;
  console.log(`  estimated fee ${fee.toFixed(3)} XLM`);
  if (fee > 30) throw new Error(`fee ${fee.toFixed(0)} XLM is too high; run contract-ttl.ts first`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(dep);
  return (await sendAndWait(prepared)).hash;
}

for (let round = 0; round < 2; round++) {
  const [X, Y] = await reserves();
  const price = Y / X;
  console.log(`${adapterKey} ${tokenKey}: reserves ≈ ${(X / 1e7).toFixed(3)} / ${(Y / 1e7).toFixed(2)} USD, price ${price.toFixed(4)}, target ${target}`);
  if (Math.abs(price / target - 1) < 0.002) break;
  const k = X * Y;
  if (price > target) {
    const Xn = Math.sqrt(k / target);
    const amt = BigInt(Math.floor((Xn - X) / F));
    console.log(`  sell ${(Number(amt) / 1e7).toFixed(4)} ${tokenKey} -> tx ${await swap(asset, usd, amt)}`);
  } else {
    const Yn = Math.sqrt(k * target);
    const amt = BigInt(Math.floor((Yn - Y) / F));
    console.log(`  sell ${(Number(amt) / 1e7).toFixed(2)} TESTUSD -> tx ${await swap(usd, asset, amt)}`);
  }
}
