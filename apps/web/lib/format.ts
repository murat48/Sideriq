export const S7 = 10_000_000n;

/** Format a 7-decimal fixed-point integer. */
export function f7(v: bigint | number | string | null | undefined, dp = 2): string {
  if (v === null || v === undefined) return "—";
  const b = BigInt(v);
  const neg = b < 0n;
  const a = neg ? -b : b;
  const whole = a / S7;
  const frac = (a % S7).toString().padStart(7, "0").slice(0, dp);
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${w}${dp > 0 ? "." + frac : ""}`;
}

/** Dollars rounded to the nearest cent, for amounts that are computed rather than held. */
export const usd2 = (v: bigint) => f7(((v + 50_000n) / 100_000n) * 100_000n);

/** Parse a decimal string into a 7-decimal fixed-point integer (truncating). */
export function p7(s: string): bigint {
  const t = s.trim().replace(/,/g, "");
  if (!/^\d*(\.\d*)?$/.test(t) || t === "" || t === ".") throw new Error(`Invalid amount: "${s}"`);
  const [w, f = ""] = t.split(".");
  return BigInt(w || "0") * S7 + BigInt((f + "0000000").slice(0, 7));
}

export function safeP7(s: string): bigint | null {
  try {
    return p7(s);
  } catch {
    return null;
  }
}

export const ts = (t: bigint | number) => new Date(Number(t) * 1000).toISOString().replace("T", " ").slice(0, 16) + "Z";

export function rel(t: bigint | number): string {
  const d = Number(t) - Math.floor(Date.now() / 1000);
  const a = Math.abs(d);
  const s = a < 120 ? `${a}s` : a < 7200 ? `${Math.round(a / 60)}m` : a < 172800 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}

/** Soroban enums decode as ["Variant", ...fields]. */
export const variant = (e: unknown): string => (Array.isArray(e) ? String(e[0]) : String(e));

export type PayoffNative = ["Put", bigint] | ["PutSpread", bigint, bigint];
/** A price with as many decimals as its size needs: 3,600 · 44.5 · 1.05 (trailing zeros dropped). */
export function fpx(v: bigint | null | undefined): string {
  if (v === null || v === undefined) return "—";
  const a = v < 0n ? -v : v;
  const dp = a >= 1000n * S7 ? 0 : a >= 10n * S7 ? 2 : 4;
  const s = f7(v, dp);
  return dp === 0 ? s : s.replace(/\.?0+$/, "");
}
export function payoffLabel(p: PayoffNative): string {
  return p[0] === "Put" ? `Put ${fpx(p[1])}` : `Put spread ${fpx(p[1])} / ${fpx(p[2])}`;
}
export function maxPayoutPerUnit(p: PayoffNative): bigint {
  return p[0] === "Put" ? p[1] : p[1] - p[2];
}
export function intrinsic(p: PayoffNative, spot: bigint): bigint {
  const hi = p[1];
  const lo = p[0] === "Put" ? 0n : p[2];
  if (spot >= hi) return 0n;
  return spot <= lo ? hi - lo : hi - spot;
}
