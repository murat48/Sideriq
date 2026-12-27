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
/** The contract refuses a larger share: the owner keeps at least half of a rise. */
export const MAX_SHARE_BPS = 5_000;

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

/** The price from which the seller earns no more: everything above it is the owner's. */
export const fullGainAt = (t: Pick<GainTerms, "qty" | "gain_from" | "share_bps" | "max_gain">) =>
  t.qty > 0n && t.share_bps > 0 ? t.gain_from + (t.max_gain * 10_000n * S7) / (BigInt(t.share_bps) * t.qty) : null;

/** How far below the floor the seller pays, in percent. */
export const coveredPct = (t: Pick<GainTerms, "floor" | "low">) => (t.low === 0n ? 100 : Number(((Number(t.floor - t.low) / Number(t.floor)) * 100).toFixed(1)));
