import { S7 } from "./format";

export const STOP_FLOOR_BPS = 500n; // a stop-loss sells at most 5% below its trigger unless the user changes it

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Least TESTUSD a stop-loss accepts for `qty`, `bps` below the trigger. At least 1 unit: the engine rejects zero. */
export function stopMinOut(qty: bigint, trigger: bigint, bps: bigint = STOP_FLOOR_BPS): bigint {
  const v = ceilDiv(qty * trigger * (10_000n - bps), S7 * 10_000n);
  return v > 0n ? v : 1n;
}

/** TESTUSD that a sell of `qty` at `price` must bring in, rounded in the seller's favour. */
export const limitMinOut = (qty: bigint, price: bigint) => ceilDiv(qty * price, S7);
