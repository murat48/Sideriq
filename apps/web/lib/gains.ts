"use client";
/** Shared gains (contracts/stellar/contracts/gain_share): an owner is protected against a fall and gives a part of the rise. No fee. */
import { SHARE_VOL, balancedKeep } from "@sideriq/sdk";
import { D } from "./config";
import { S7 } from "./format";
import { addr, read, readRecords } from "./stellar";
import { PRODUCTS, type Product } from "./products";
import type { Feed } from "./protocol";

export interface GainTerms {
  instrument: string;
  qty: bigint;
  /** percentages count from the price at which somebody accepts */
  loss_bps: number;
  /** the other side's part of the rest of a fall */
  cover_bps: number;
  keep_bps: number;
  share_bps: number;
  expiry: bigint;
  valid_until: bigint;
}

export interface Deal {
  id: bigint;
  terms: GainTerms;
  owner: string;
  seller: string | null;
  token: string;
  oracle: { feeds: Feed[]; min_sources: number };
  status: ["Open" | "Active" | "Settled" | "Voided" | "Cancelled"];
  created_at: bigint;
  /** zero until somebody accepts */
  start_price: bigint;
  floor: bigint;
  gain_from: bigint;
  /** the seller's dollars */
  locked: bigint;
  settle_price: bigint;
  /** dollars */
  to_owner: bigint;
  /** units of the asset */
  to_seller: bigint;
}

/** Calls a smart account's policy must allow. */
export const GAIN_CALLS = ["accept", "cancel", "claim_to", "create"];
/**
 * The Price floors page offers two rules. "Limit my loss": the owner loses at most X, keeps the first Y of a gain, and shares the rest half and half.
 * The other side pays all of a deeper fall and locks the whole floor, so "at most" holds however deep it is.
 * "Half and half": every gain and every loss is shared equally, whatever its size. The contract also allows other terms.
 */
export const HALF_BPS = 5_000;
type Shares = Pick<GainTerms, "loss_bps" | "cover_bps" | "keep_bps" | "share_bps">;
export const EVEN: Shares = { loss_bps: 0, cover_bps: HALF_BPS, keep_bps: 0, share_bps: HALF_BPS };
export const isEven = (t: Shares) => t.loss_bps === 0 && t.keep_bps === 0 && t.cover_bps === HALF_BPS && t.share_bps === HALF_BPS;
export const isLimit = (t: Shares) => t.loss_bps > 0 && t.cover_bps === 10_000 && t.share_bps === HALF_BPS;

/** Y for a given X and time, so that both sides give about as much as they get. On the simulated price they are equal. null: no fair Y exists. */
export const fairKeep = (P: Product, lossBps: number, secs: number) => (P.fixture ? lossBps : balancedKeep(lossBps, secs, SHARE_VOL[P.id] ?? SHARE_VOL.TGOLD));

export interface Split { qty: bigint; from: bigint; floor: bigint; gain_from: bigint; cover_bps: number; share_bps: number; locked: bigint }
/** What the terms mean if somebody accepts at this price, rounded as the contract does. */
export function splitAt(t: Shares & { qty: bigint }, price: bigint): Split {
  const floor = (price * BigInt(10_000 - t.loss_bps)) / 10_000n;
  const gain_from = (price * BigInt(10_000 + t.keep_bps) + 9_999n) / 10_000n;
  const whole = (t.qty * floor + S7 - 1n) / S7;
  return { qty: t.qty, from: price, floor, gain_from, cover_bps: t.cover_bps, share_bps: t.share_bps, locked: (whole * BigInt(t.cover_bps) + 9_999n) / 10_000n };
}
export const worth = (qty: bigint, price: bigint) => (qty * price) / S7;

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
export function resultAt(t: Split, price: bigint) {
  const toOwner = price >= t.floor ? 0n : (worth(t.qty, t.floor - price) * BigInt(t.cover_bps)) / 10_000n;
  const rise = price <= t.gain_from ? 0n : worth(t.qty, price - t.gain_from);
  return { toOwner, toSeller: (rise * BigInt(t.share_bps)) / 10_000n };
}
