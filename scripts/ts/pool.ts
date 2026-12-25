/** Moving a constant-product TEST pool to a price, with the operator's own TEST tokens. Used by rebalance-pool.ts and sim-price.ts. */
import { rpc } from "@stellar/stellar-sdk";
import { addr, deployments, i128, sendAndWait } from "./lib.ts";
import type { Keeper } from "./keeper-core.ts";

const d = deployments();
const F = 0.997;
const MAX_FEE_XLM = 30; // a call that has to renew contract TTL at high rent can cost far more (see contract-ttl.ts)

/** Null when the pool is within `off` of the target; else the price it had and the swap that moved it. */
export async function movePool(k: Keeper, venue: string, id: string, target: number, off: number, log: (m: string) => void): Promise<{ price: number; hash: string | null } | null> {
  const me = k.kp.publicKey();
  const asset = d[id.toLowerCase()];
  const quote = async (tin: string, tout: string, amt: bigint) =>
    Number((await k.sim(d[venue], "quote_exact_in", [addr(tin), addr(tout), i128(amt)])).value);
  const swap = async (tin: string, tout: string, amt: bigint) => {
    const have = BigInt((await k.sim(tin, "balance", [addr(me)])).value as bigint);
    if (have < amt) {
      log(`${venue}: needs ${(Number(amt) / 1e7).toFixed(2)} but the keeper holds ${(Number(have) / 1e7).toFixed(2)}; moving the pool as far as that goes`);
      amt = have;
    }
    if (amt <= 0n) return null;
    const out = await quote(tin, tout, amt);
    const s = await k.sim(d[venue], "swap_exact_in", [addr(me), addr(tin), addr(tout), i128(amt), i128(BigInt(Math.floor(out * 0.99))), addr(me)]);
    const ok = s.s as rpc.Api.SimulateTransactionSuccessResponse;
    const fee = Number(ok.minResourceFee) / 1e7;
    if (fee > MAX_FEE_XLM) throw new Error(`network fee ${fee.toFixed(0)} XLM is too high; run npm run ttl first`);
    const tx = rpc.assembleTransaction(s.tx, ok).build();
    tx.sign(k.kp);
    return (await sendAndWait(tx)).hash;
  };
  // reserves (7-dp units) of asset and usd, estimated from two asset->usd quotes (x*y=k with a fixed fee)
  const a1 = 1e6, a2 = 1e8;
  const [q1, q2] = await Promise.all([quote(asset, d.testusd, BigInt(a1)), quote(asset, d.testusd, BigInt(a2))]);
  const Y = (a1 - a2) / (a1 / q1 - a2 / q2);
  const X = a1 * F * (Y / q1 - 1);
  const price = Y / X;
  if (Math.abs(price / target - 1) <= off) return null;
  const hash = price > target
    ? await swap(asset, d.testusd, BigInt(Math.floor((Math.sqrt((X * Y) / target) - X) / F)))
    : await swap(d.testusd, asset, BigInt(Math.floor((Math.sqrt(X * Y * target) - Y) / F)));
  return { price, hash };
}
