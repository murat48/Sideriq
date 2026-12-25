/**
 * Auto-buy plans ("$50 of gold every day", with a price floor for whoever wants one): the terms an owner
 * signs, what a floor adds up to in the worst case, and how a run picks its offer and splits the money.
 * The contract (contracts/stellar/contracts/auto_buy) enforces every number here itself.
 */
import { levelOf } from "./pricing.ts";

const S7 = 10_000_000n;
const BPS = 10_000n;
const DAY = 86_400;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export interface PlanTerms {
  daily: bigint;
  runs: number;
  interval: number;
  /** Buy a put (a price floor, from whoever sells one) with every purchase. */
  with_put: boolean;
  min_strike_bps: number;
  max_premium_bps: number;
  term_min: number;
  term_max: number;
  max_dev_bps: number;
  max_price: bigint;
  take_profit_bps: number;
  /** Instrument bought with the money of the take-profit sale, in the same transaction. Null: the owner gets the money. */
  then_buy: string | null;
}

/**
 * Per level (tight, balanced, light): the least strike and the most premium, in bps. The strike sits
 * a little below the writer's own level, so a price move between two quotes does not stop the plan.
 */
export const PLAN_LEVELS: Record<string, readonly (readonly [number, number])[]> = {
  TGOLD: [[9_700, 200], [9_420, 100], [9_150, 50]],
  TSILVER: [[9_400, 400], [8_950, 200], [8_450, 100]],
  TEUR: [[9_930, 100], [9_800, 50], [9_650, 30]],
  TBOND: [[9_965, 50], [9_935, 30], [9_885, 20]],
};
/** Each guarantee runs about a week from its own purchase. */
const TERM_MIN = 4 * DAY, TERM_MAX = 11 * DAY;
/** How long the sell order of a purchase without a guarantee waits; then the asset goes back to its owner. */
export const ORDER_DAYS = 30;
export const PLAN_MAX_DEV_BPS = 100;
/** SIDERIQ's fee on the money that goes to a purchase or a switch. Fixed in the deployed contracts (`fee_info`); the first versions had none. */
export const FEE_BPS = 20;

/** `level` null: a plan without a guarantee. */
export function planTerms(p: { instrument: string; level: number | null; daily: bigint; runs: number; interval?: number; takeProfitBps?: number; thenBuy?: string | null; maxPrice?: bigint }): PlanTerms {
  const put = p.level !== null;
  const [strike, premium] = p.level !== null ? (PLAN_LEVELS[p.instrument] ?? PLAN_LEVELS.TGOLD)[p.level] : [0, 0];
  return {
    daily: p.daily, runs: p.runs, interval: p.interval ?? DAY, with_put: put, min_strike_bps: strike, max_premium_bps: premium,
    term_min: put ? TERM_MIN : 0, term_max: put ? TERM_MAX : ORDER_DAYS * DAY, max_dev_bps: PLAN_MAX_DEV_BPS, max_price: p.maxPrice ?? 0n, take_profit_bps: p.takeProfitBps ?? 0,
    then_buy: (p.takeProfitBps && p.thenBuy) || null,
  };
}

/** What goes to the swap in a plan without a guarantee: the day's money less the fee on it. */
export const planSpend = (daily: bigint, feeBps = FEE_BPS) => (daily * BPS) / (BPS + BigInt(feeBps));

/**
 * The least one day's purchase is worth on its guarantee's date, whatever happens (plans with a guarantee only): highest premium, the fee,
 * highest price above the market and lowest strike the contract accepts. Rounded down.
 */
export function planFloor(t: Pick<PlanTerms, "daily" | "min_strike_bps" | "max_premium_bps" | "max_dev_bps">, feeBps = FEE_BPS): bigint {
  const spot = t.daily - (t.daily * BigInt(t.max_premium_bps)) / BPS - (t.daily * BigInt(feeBps)) / BPS;
  return (spot * BigInt(t.min_strike_bps)) / (BPS + BigInt(t.max_dev_bps));
}

export interface PlanOffer {
  id: bigint;
  instrument: string;
  payoff: readonly unknown[];
  qty_total: bigint;
  qty_filled: bigint;
  premium_per_unit: bigint;
  expiry: bigint;
  valid_until: bigint;
  designated_buyer?: string | null;
  status: readonly [string] | string[];
}

/**
 * Offers a run may use, best first: the level the owner asked for before a tighter (dearer) one,
 * then the longest guarantee, then the cheapest. `need` is the quantity to cover.
 */
export function planOffers<O extends PlanOffer>(offers: O[], instrument: string, t: PlanTerms, spot: bigint, need: bigint, now: number): O[] {
  const strike = (o: O) => BigInt(o.payoff[1] as bigint);
  const least = ceilDiv(spot * BigInt(t.min_strike_bps), BPS);
  return offers
    .filter((o) =>
      o.instrument === instrument && o.status[0] === "Open" && o.payoff[0] === "Put" && !o.designated_buyer
      && Number(o.valid_until) > now + 60 && BigInt(o.qty_total) - BigInt(o.qty_filled) >= need && strike(o) >= least
      // a minute inside the window: the ledger clock and ours differ
      && Number(o.expiry) >= now + t.term_min + 60 && Number(o.expiry) <= now + t.term_max - 60)
    .sort((a, b) =>
      levelOf(instrument, strike(b), spot) - levelOf(instrument, strike(a), spot)
      || Number(BigInt(b.expiry) - BigInt(a.expiry))
      || Number(BigInt(a.premium_per_unit) - BigInt(b.premium_per_unit)));
}

/**
 * How much of the daily amount goes to the swap, so that the rest covers the fee and the premium for everything
 * received. `out` is a venue's quote for the whole daily amount. Null: the premium is above the
 * owner's cap. Leaves 0.05% of the day's money as room for the quote to move; it stays in the plan.
 */
export function planSplit(t: Pick<PlanTerms, "daily" | "max_premium_bps">, out: bigint, premiumPerUnit: bigint, feeBps = FEE_BPS): bigint | null {
  if (out <= 0n) return null;
  // spot + spot * fee + out * spot / daily * premium <= daily
  const all = t.daily * S7 * (BPS + BigInt(feeBps)) + out * premiumPerUnit * BPS;
  const spot = (t.daily * t.daily * S7 * BPS) / all - t.daily / 2_000n;
  const cap = (t.daily * BigInt(t.max_premium_bps)) / BPS;
  if (spot <= 0n || ceilDiv(out * spot * premiumPerUnit, t.daily * S7) > cap) return null;
  const least = t.daily - cap - (t.daily * BigInt(feeBps)) / BPS;
  return spot < least ? least : spot;
}

