"use client";
import { D } from "./config";
import { addr, i128, read, sym, tryRead, u32, u64 } from "./stellar";
import type { PayoffNative } from "./format";

export interface PriceData {
  price: bigint;
  timestamp: bigint;
}

export interface Feed {
  oracle: string;
  asset: unknown;
  decimals: number;
  resolution: number;
  max_age: bigint;
  label: string;
}

export interface Instrument {
  id: string;
  token: string;
  decimals: number;
  class: [string];
  issuer: string;
  underlying: string;
  restrictions: string;
  oracle: { feeds: Feed[]; min_sources: number; max_dev_bps: number; obs_window: bigint; max_future_skew: bigint };
  spot_enabled: boolean;
  options_enabled: boolean;
  [k: string]: unknown;
}

export interface Offer {
  id: bigint;
  writer: string;
  instrument: string;
  payoff: PayoffNative;
  qty_total: bigint;
  qty_filled: bigint;
  premium_per_unit: bigint;
  expiry: bigint;
  valid_until: bigint;
  created_at: bigint;
  designated_buyer: string | null;
  collateral_total: bigint;
  collateral_assigned: bigint;
  status: [string];
  /** Oracle policy snapshotted when the offer was created. */
  oracle: { feeds: Feed[]; min_sources: number };
  [k: string]: unknown;
}

export interface Position {
  id: bigint;
  offer_id: bigint;
  owner: string;
  writer: string;
  instrument: string;
  payoff: PayoffNative;
  qty: bigint;
  premium_paid: bigint;
  fee_paid: bigint;
  collateral: bigint;
  expiry: bigint;
  status: [string];
  settle_price: bigint;
  buyer_payout: bigint;
  writer_payout: bigint;
}

export interface Order {
  id: bigint;
  owner: string;
  instrument: string;
  kind: [string, ...unknown[]];
  escrow_token: string;
  escrow_amount: bigint;
  deadline: bigint;
  status: [string];
  created_at: bigint;
  remote_ref: Uint8Array | null;
}

export interface ExecResult {
  adapter: string;
  spent: bigint;
  received: bigint;
  option_position: bigint;
  premium: bigint;
  refunded: bigint;
  executed_at: bigint;
}

export const instruments = async (): Promise<Instrument[]> => {
  const ids = await read<string[]>(D.registry, "instruments");
  return Promise.all(ids.map((id) => read<Instrument>(D.registry, "instrument", [sym(id)])));
};

export const spotPrice = (id: string) => read<PriceData>(D.registry, "spot_price", [sym(id)]);

export async function feedPrices(inst: Instrument) {
  return Promise.all(
    inst.oracle.feeds.map(async (f) => ({
      feed: f,
      last: await tryRead<PriceData | null>(f.oracle, "lastprice", [assetScVal(f.asset)]),
    })),
  );
}

function assetScVal(a: unknown) {
  // Sep40Asset::Other(Symbol) / ::Stellar(Address), decoded as ["Other","XAU"]
  const [k, v] = a as [string, string];
  return k === "Other" ? vecOf(sym("Other"), sym(v)) : vecOf(sym("Stellar"), addr(v));
}
import { xdr } from "@stellar/stellar-sdk";
const vecOf = (...v: xdr.ScVal[]) => xdr.ScVal.scvVec(v);

export async function marketCounts() {
  const [offers, positions] = await read<[bigint, bigint]>(D.options_market, "counts");
  return { offers, positions };
}

export async function allOffers(): Promise<Offer[]> {
  const { offers } = await marketCounts();
  const out: Offer[] = [];
  for (let start = 1n; start <= offers; start += 50n) {
    out.push(...(await read<Offer[]>(D.options_market, "offers", [u64(start), u32(50)])));
  }
  return out;
}

export async function allPositions(): Promise<Position[]> {
  const { positions } = await marketCounts();
  const ids = Array.from({ length: Number(positions) }, (_, i) => BigInt(i + 1));
  return Promise.all(ids.map((id) => read<Position>(D.options_market, "position", [u64(id)])));
}

export const quoteFill = (offerId: bigint, qty: bigint) => read<[bigint, bigint]>(D.options_market, "quote_fill", [u64(offerId), i128(qty)]);

export const marketTotals = () => read<Record<string, bigint>>(D.options_market, "totals");
export const marketSolvency = () => read<[bigint, bigint]>(D.options_market, "solvency");
export const marketConfig = () => read<[string, string, string, number, bigint, boolean]>(D.options_market, "config");
export const credit = (who: string) => read<bigint>(D.options_market, "credit", [addr(who)]);

export async function allOrders(): Promise<(Order & { result: ExecResult | null })[]> {
  const n = Number(await read<bigint>(D.order_engine, "order_count"));
  const ids = Array.from({ length: n }, (_, i) => BigInt(i + 1));
  return Promise.all(
    ids.map(async (id) => ({
      ...(await read<Order>(D.order_engine, "order", [u64(id)])),
      result: await tryRead<ExecResult>(D.order_engine, "order_result", [u64(id)]),
    })),
  );
}

export const engineSolvency = (token: string) => read<[bigint, bigint]>(D.order_engine, "solvency", [addr(token)]);

/** Exact-in quote from a swap adapter (every SIDERIQ adapter exposes `quote_exact_in`). */
export const ammQuote = (tokenIn: string, tokenOut: string, amountIn: bigint, adapter: string = D.test_amm) =>
  read<bigint>(adapter, "quote_exact_in", [addr(tokenIn), addr(tokenOut), i128(amountIn)]);

/** A feed is a FIXTURE when its registered label says so; anything else is a live third-party oracle. */
export const isFixtureFeed = (label: string) => /fixture/i.test(label);
/** A feed is RELAYED when its label says so: market data from an off-chain source, posted by one SIDERIQ operator key. */
export const isRelayFeed = (label: string) => /relay/i.test(label);

export const ammReserves = () => tryRead<[bigint, bigint]>(D.test_amm, "reserves");
