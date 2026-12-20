/**
 * Mirror of contracts/stellar/crates/math for display and pre-trade checks.
 * Integer bigint only. The contract remains the source of truth.
 */
export type Payoff = { kind: "Put"; strike: bigint } | { kind: "PutSpread"; strikeHigh: bigint; strikeLow: bigint };

const ceilDiv = (a: bigint, d: bigint) => (a % d === 0n ? a / d : a / d + 1n);

export function maxPayoutPerUnit(p: Payoff): bigint {
  return p.kind === "Put" ? p.strike : p.strikeHigh - p.strikeLow;
}

export function intrinsicPerUnit(p: Payoff, spot: bigint): bigint {
  if (p.kind === "Put") return p.strike > spot ? p.strike - spot : 0n;
  const raw = p.strikeHigh > spot ? p.strikeHigh - spot : 0n;
  const cap = p.strikeHigh - p.strikeLow;
  return raw > cap ? cap : raw;
}

export const requiredCollateral = (p: Payoff, qty: bigint, scale: bigint) => ceilDiv(qty * maxPayoutPerUnit(p), scale);
export const payout = (p: Payoff, qty: bigint, spot: bigint, scale: bigint) => (qty * intrinsicPerUnit(p, spot)) / scale;
export const premiumFor = (qty: bigint, ppu: bigint, scale: bigint) => ceilDiv(qty * ppu, scale);
export const fee = (amount: bigint, bps: bigint) => (amount * bps) / 10_000n;

/** Points for a payoff chart: buyer and writer P&L of the option alone. */
export function payoffCurve(p: Payoff, qty: bigint, premium: bigint, scale: bigint, from: bigint, to: bigint, steps = 60) {
  const out: { spot: bigint; buyer: bigint; writer: bigint }[] = [];
  for (let i = 0; i <= steps; i++) {
    const spot = from + ((to - from) * BigInt(i)) / BigInt(steps);
    const pay = payout(p, qty, spot, scale);
    out.push({ spot, buyer: pay - premium, writer: premium - pay });
  }
  return out;
}

/** Protected position (underlying + option) P&L versus entry. */
export function protectedCurve(p: Payoff, qty: bigint, entryCost: bigint, premium: bigint, scale: bigint, from: bigint, to: bigint, steps = 60) {
  const out: { spot: bigint; unprotected: bigint; protected: bigint }[] = [];
  for (let i = 0; i <= steps; i++) {
    const spot = from + ((to - from) * BigInt(i)) / BigInt(steps);
    const value = (qty * spot) / scale;
    out.push({ spot, unprotected: value - entryCost, protected: value - entryCost - premium + payout(p, qty, spot, scale) });
  }
  return out;
}

export const S7 = 10_000_000n;
export function fmt7(v: bigint, dp = 2): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / S7;
  const frac = (a % S7).toString().padStart(7, "0").slice(0, dp);
  return `${neg ? "-" : ""}${whole.toLocaleString("en-US")}${dp > 0 ? "." + frac : ""}`;
}
export function parse7(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{0,7})?$/.test(t)) throw new Error(`invalid amount: ${s}`);
  const [w, f = ""] = t.split(".");
  return BigInt(w) * S7 + BigInt((f + "0000000").slice(0, 7));
}
