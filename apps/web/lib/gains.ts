"use client";
/** Shared gains (contracts/stellar/contracts/gain_share): a floor without a fee, paid for with a part of the rise. */
import { D } from "./config";
import { S7 } from "./format";
import { addr, read, readRecords } from "./stellar";
import { PRODUCTS } from "./products";
import type { Feed } from "./protocol";

export interface GainTerms {
  instrument: string;
  qty: bigint;
  floor: bigint;
  low: bigint;
  gain_from: bigint;
  share_bps: number;
  max_gain: bigint;
  expiry: bigint;
  valid_until: bigint;
}

export interface Deal {
  id: bigint;
  terms: GainTerms;
  seller: string;
  owner: string | null;
  token: string;
  locked: bigint;
  oracle: { feeds: Feed[]; min_sources: number };
  status: ["Open" | "Active" | "Settled" | "Voided" | "Cancelled"];
  created_at: bigint;
  settle_price: bigint;
  /** dollars */
  to_owner: bigint;
  /** units of the asset */
  to_seller: bigint;
}

/** Calls a smart account's policy must allow. */
export const GAIN_CALLS = ["accept", "cancel", "claim_to", "create"];
/**
 * The one rule of the Price floors page: the owner loses at most X, keeps the first X of a gain, and shares the rest half and half.
 * The seller locks the whole floor, so "at most" holds however deep the fall is. The contract also allows other terms.
 */
export const HALF_BPS = 5_000;
/** The contract wants a limit on what the seller earns; the page sets none anybody could reach. */
export const NO_LIMIT = 1_000_000_000n * S7;
export const isSimple = (t: GainTerms) => t.low === 0n && t.share_bps === HALF_BPS && t.max_gain >= NO_LIMIT;

export async function allDeals(): Promise<Deal[]> {
  if (!D.gain_share) return [];
  return readRecords<Deal>(D.gain_share, "Deal", Number(await read<bigint>(D.gain_share, "count")), "deal");
}

/** What the contract still owes this account from finished deals, per token. */
export async function gainCredits(who: string, deals: Deal[]): Promise<{ token: string; symbol: string; amount: bigint }[]> {
  const done = deals.filter((d) => (d.status[0] === "Settled" || d.status[0] === "Voided") && (d.seller === who || d.owner === who));
  const tokens = done.length ? [...new Set([D.testusd, ...done.map((d) => d.token)])] : [];
  const all = await Promise.all(tokens.map(async (token) => ({
    token,
    symbol: PRODUCTS.find((p) => p.token === token)?.id ?? "TESTUSD",
    amount: BigInt(await read<bigint>(D.gain_share, "credit", [addr(who), addr(token)])),
  })));
  return all.filter((c) => c.amount > 0n);
}

/** Dollars each side gets at this price, as the contract computes it. */
export function resultAt(t: Pick<GainTerms, "qty" | "floor" | "low" | "gain_from" | "share_bps" | "max_gain">, price: bigint) {
  const fall = price >= t.floor ? 0n : (t.qty * (t.floor - (price > t.low ? price : t.low))) / S7;
  const rise = price <= t.gain_from ? 0n : (t.qty * (price - t.gain_from)) / S7;
  const share = (rise * BigInt(t.share_bps)) / 10_000n;
  return { toOwner: fall, toSeller: share < t.max_gain ? share : t.max_gain };
}
