/**
 * Off-chain premium estimate for the put / put-spread offers a writer quotes.
 * Black-Scholes, zero rates, one flat volatility. It is a quoting aid only:
 * the contracts never use it, and settle with integer math on their own.
 */
export const YEAR_SECS = 365 * 86400;

function normCdf(x: number): number {
  // Zelen & Severo 26.2.17, |error| < 7.5e-8
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const p = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)) * p;
  return x >= 0 ? 1 - tail : tail;
}

export function putValue(spot: number, strike: number, years: number, vol: number): number {
  if (strike <= 0) return 0;
  if (years <= 0 || vol <= 0) return Math.max(strike - spot, 0);
  const s = vol * Math.sqrt(years);
  const d1 = Math.log(spot / strike) / s + s / 2;
  return strike * normCdf(s - d1) - spot * normCdf(-d1);
}

/** Value of Put(high) when low = 0, else of PutSpread(high, low). */
export const spreadValue = (spot: number, high: number, low: number, years: number, vol: number) =>
  putValue(spot, high, years, vol) - putValue(spot, low, years, vol);

/** Annualized standard deviation of daily log returns. */
export function realizedVol(closes: number[], tradingDays = 252): number {
  if (closes.length < 3 || closes.some((c) => !(c > 0))) throw new Error("need at least 3 positive closes");
  const r = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  return Math.sqrt((r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1)) * tradingDays);
}

/** Premium per whole unit at 7 dp: model value plus a writer margin, rounded up, at least 1. */
export function quotePremium(q: { spot: bigint; high: bigint; low: bigint; secs: number; vol: number; marginBps: number }): bigint {
  const v = spreadValue(Number(q.spot), Number(q.high), Number(q.low), q.secs / YEAR_SECS, q.vol);
  const p = Math.ceil(v * (1 + q.marginBps / 10_000));
  return BigInt(Math.max(1, p));
}

/** 15:00 UTC on the day of `at`, or on the next day with metal and FX prices: weekends, 25 December and 1 January have none. */
export function expiryOn(at: number): number {
  const d = new Date(at * 1000);
  d.setUTCHours(15, 0, 0, 0);
  const closed = () => d.getUTCDay() % 6 === 0 || (d.getUTCMonth() === 11 && d.getUTCDate() === 25) || (d.getUTCMonth() === 0 && d.getUTCDate() === 1);
  while (closed()) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime() / 1000;
}

/** About `days` ahead, on a day with prices. */
export const nextExpiry = (now: number, days: number): number => expiryOn(now + days * 86400);

/**
 * Guaranteed-price levels a writer keeps open per instrument, as strike / price:
 * tight, balanced, light. Silver moves more than gold, the euro less and the bond token hardly, so their steps differ.
 */
export const LEVELS: Record<string, readonly [number, number, number]> = {
  TGOLD: [0.985, 0.957, 0.93],
  TSILVER: [0.97, 0.92, 0.87],
  TEUR: [0.995, 0.985, 0.97],
  TBOND: [0.998, 0.995, 0.99],
};

/** How long a guarantee runs, in days: about a week, a month and three months (the registry allows 90 days). */
export const TERMS = [7, 30, 85] as const;

/** Which term (index into TERMS) an offer belongs to, from its length when it was created. */
export function termOf(secs: number): number {
  const days = secs / 86400;
  return days < 15 ? 0 : days < 50 ? 1 : 2;
}

/** Which level (0 tight, 1 balanced, 2 light) a strike is closest to at this price. */
export function levelOf(instrument: string, strike: bigint, spot: bigint): number {
  const r = Number(strike) / Number(spot);
  const l = LEVELS[instrument] ?? LEVELS.TGOLD;
  return l.reduce((best, x, i) => (Math.abs(x - r) < Math.abs(l[best] - r) ? i : best), 0);
}

/**
 * Most a buyer can lose at expiry: everything paid, minus what the guaranteed quantity is worth at the strike.
 * `qty` must be both held and covered by a Put. Rounded against the buyer; never below zero.
 */
export function maxLoss(q: { paid: bigint; premium: bigint; qty: bigint; strike: bigint; unitScale: bigint }): bigint {
  const l = q.paid + q.premium - (q.qty * q.strike) / q.unitScale;
  return l > 0n ? l : 0n;
}

/** Why a live offer should be replaced, or null to keep it. `fair` is quotePremium for the offer's own terms now. */
export function requoteReason(o: { premium: bigint; fair: bigint; remaining: bigint; target: bigint; validSecs: number; movePct?: bigint; minValid?: number }): string | null {
  if (o.validSecs < (o.minValid ?? 2 * 86400)) return "expires soon";
  if (o.remaining * 4n < o.target) return "less than a quarter of the capacity is left";
  const diff = o.fair > o.premium ? o.fair - o.premium : o.premium - o.fair;
  const pct = o.movePct ?? 15n;
  return diff * 100n > o.premium * pct ? `fair premium moved more than ${pct}%` : null;
}

/** Yearly volatility assumed when a shared gain is balanced. Fixed round numbers: both sides must see the same rule. */
export const SHARE_VOL: Record<string, number> = { TGOLD: 0.2, TSILVER: 0.45, TEUR: 0.08, TBOND: 0.02 };

/** ln of the average excess over `d` standard deviations of a normal distribution, accurate far in the tail too. */
function lnExcess(d: number): number {
  // E[(X-d)+] = phi(d) * integral over u > 0 of u * exp(-d*u - u^2/2)
  const n = 200, w = Math.min(8, 40 / (d + 1)) / n;
  let sum = 0;
  for (let i = 0; i <= n; i++) sum += (i % n === 0 ? 1 : i % 2 ? 4 : 2) * i * w * Math.exp(-d * i * w - (i * w) ** 2 / 2);
  return Math.log((sum * w) / 3) - (d * d) / 2 - Math.log(2 * Math.PI) / 2;
}

/**
 * The first part of a gain an owner keeps alone (bps) so that half of the gain beyond it is worth, on average,
 * as much as the fall beyond `lossBps` that the other side pays for. A symmetric model without a trend: an estimate, not a promise.
 * null when no such part exists: even half of every gain would not pay for the risk.
 */
export function balancedKeep(lossBps: number, secs: number, vol: number): number | null {
  const s = vol * Math.sqrt(Math.max(secs, 1) / YEAR_SECS) * 10_000;
  const want = lnExcess(lossBps / s) + Math.LN2;
  if (want > lnExcess(0)) return null;
  let lo = 0, hi = lossBps / s;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (lnExcess(mid) > want) lo = mid;
    else hi = mid;
  }
  return Math.floor((lo * s) / 10) * 10;
}
