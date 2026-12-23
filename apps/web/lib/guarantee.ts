import { LEVELS, levelOf, maxLoss } from "@sideriq/sdk";
import type { VENUES } from "./config";
import { D } from "./config";
import { f7, S7 } from "./format";
import { ammQuote, type Offer } from "./protocol";
import type { Product } from "./products";

/**
 * A "guaranteed price" is a fully collateralized put: at expiry the buyer is paid the
 * difference if the price is below the strike. These helpers pick the offer for each
 * level and work out the most a buyer can lose.
 */
export const LEVEL_NAMES = ["Tight", "Balanced", "Light"] as const;
export const DEFAULT_LEVEL = 1;
export type Levels = (Offer | null)[];

/** Newest open public put per level that still has `need` units left. */
export function putLevels(offers: Offer[] | null, instrument: string, spot: bigint | null, need = 0n, validFor = 60): Levels {
  const now = Date.now() / 1000;
  const out: Levels = [null, null, null];
  const puts = (offers ?? [])
    .filter((o) => o.instrument === instrument && o.payoff[0] === "Put" && o.status[0] === "Open" && !o.designated_buyer && Number(o.valid_until) > now + validFor)
    .filter((o) => o.qty_total - o.qty_filled > 0n && o.qty_total - o.qty_filled >= need)
    .toReversed();
  if (puts.length === 0) return out;
  // no live price (weekend): the highest strike stands for the tight level
  const top = puts.reduce((a, o) => (o.payoff[1] > a ? o.payoff[1] : a), 0n);
  const at = spot ?? BigInt(Math.round(Number(top) / (LEVELS[instrument] ?? LEVELS.TGOLD)[0]));
  for (const o of puts) out[levelOf(instrument, o.payoff[1], at)] ??= o;
  return out;
}

export const premiumOf = (o: Offer, qty: bigint) => (qty * o.premium_per_unit + S7 - 1n) / S7;
export const lossWith = (o: Offer, paid: bigint, qty: bigint) => maxLoss({ paid, premium: premiumOf(o, qty), qty, strike: o.payoff[1], unitScale: S7 });

type Venue = (typeof VENUES)[number];
export interface SwapPlan {
  quotes: { v: Venue; out: bigint }[];
  chosen: { v: Venue; out: bigint };
  out: bigint;
  minOut: bigint;
}
/** Best quote for spending `amt` TESTUSD on `P`, and the least the swap may deliver. */
export async function planSwap(P: Product, venues: readonly Venue[], amt: bigint, slipBps: bigint, venue?: string): Promise<SwapPlan> {
  const quotes = await Promise.all(venues.map(async (v) => ({ v, out: await ammQuote(D.testusd, P.token, amt, v.adapter).catch(() => 0n) })));
  const best = quotes.reduce((a, b) => (b.out > a.out ? b : a), quotes[0]);
  const chosen = quotes.find((q) => q.v.adapter === venue) ?? best;
  return { quotes, chosen, out: chosen.out, minOut: (chosen.out * (10_000n - slipBps)) / 10_000n };
}

/** A loss for display, always rounded up so the shown limit is never too small. */
export function lossText(v: bigint, dp: 0 | 2 = 0): string {
  const step = dp === 0 ? S7 : S7 / 100n;
  return f7(((v + step - 1n) / step) * step, dp);
}
