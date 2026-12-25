"use client";
import { D } from "./config";
import { addr, enumVal, i128, read, readRecords, readStored, sym, tryRead, u32, u64 } from "./stellar";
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

const feeds = new Map<string, Promise<Feed>>();
/** What the instrument's first oracle recorded at a past time (rounded down to its interval), 7 decimals. Null when it has no record. */
export async function priceAt(id: string, t: number): Promise<{ t: number; price: bigint } | null> {
  if (!feeds.has(id)) {
    const f = read<Instrument>(D.registry, "instrument", [sym(id)]).then((i) => i.oracle.feeds[0]);
    feeds.set(id, f);
    f.catch(() => feeds.delete(id));
  }
  const f = await feeds.get(id)!;
  const at = t - (t % f.resolution);
  const r = await tryRead<PriceData | null>(f.oracle, "price", [assetScVal(f.asset), u64(at)]);
  if (!r) return null;
  return { t: at, price: f.decimals >= 7 ? r.price / 10n ** BigInt(f.decimals - 7) : r.price * 10n ** BigInt(7 - f.decimals) };
}

/** Every price the instrument's first oracle recorded in the last `secs` seconds, oldest first, 7 decimals. */
export async function recentPrices(id: string, secs: number): Promise<{ t: number; price: number }[]> {
  const f = (await read<Instrument>(D.registry, "instrument", [sym(id)])).oracle.feeds[0];
  const now = Math.floor(Date.now() / 1000), end = now - (now % f.resolution);
  const times = Array.from({ length: Math.floor(secs / f.resolution) }, (_, i) => end - i * f.resolution).reverse();
  const got = await readStored<PriceData>(f.oracle, times.map((t) => enumVal("At", assetScVal(f.asset), u64(t))));
  return got.flatMap((r, i) => (r ? [{ t: times[i], price: Number(r.price) / 10 ** (f.decimals - 7) }] : []));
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
  return readRecords<Position>(D.options_market, "Position", Number(positions), "position");
}

export const quoteFill = (offerId: bigint, qty: bigint) => read<[bigint, bigint]>(D.options_market, "quote_fill", [u64(offerId), i128(qty)]);

export const marketTotals = () => read<Record<string, bigint>>(D.options_market, "totals");
export const marketSolvency = () => read<[bigint, bigint]>(D.options_market, "solvency");
export const marketConfig = () => read<[string, string, string, number, bigint, boolean]>(D.options_market, "config");
export const credit = (who: string) => read<bigint>(D.options_market, "credit", [addr(who)]);

export async function allOrders(): Promise<(Order & { result: ExecResult | null })[]> {
  const n = Number(await read<bigint>(D.order_engine, "order_count"));
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  const [orders, results] = await Promise.all([
    readRecords<Order>(D.order_engine, "Order", n, "order"),
    readStored<ExecResult>(D.order_engine, ids.map((id) => enumVal("Result", u64(id)))),
  ]);
  return Promise.all(
    orders.map(async (o, i) => ({
      ...o,
      result: results[i] ?? (o.status[0] === "Executed" ? await tryRead<ExecResult>(D.order_engine, "order_result", [u64(ids[i])]) : null),
    })),
  );
}

export interface Plan {
  /** The auto-buy contract that holds it: earlier plans stay in the version they were made in. */
  contract: string;
  id: bigint;
  owner: string;
  instrument: string;
  terms: { daily: bigint; runs: number; interval: bigint; with_put?: boolean; min_strike_bps: number; max_premium_bps: number; max_dev_bps: number; max_price: bigint; take_profit_bps: number; then_buy?: string | null; [k: string]: unknown };
  remaining: bigint;
  runs_done: number;
  next_run: bigint;
  status: [string];
  created_at: bigint;
}
export interface PlanBuy {
  at: bigint;
  spent: bigint;
  received: bigint;
  premium: bigint;
  fee: bigint;
  /** 0, like strike and expiry, when the plan has no guarantee. */
  position: bigint;
  strike: bigint;
  expiry: bigint;
  order: bigint;
}
/**
 * A plan's purchase and what became of it: dollars from its take-profit sale, what was bought with them
 * (plans with `then_buy`), and what its guarantee paid, if it has one.
 */
export type PlanBuyNow = PlanBuy & { sold: bigint; bought: bigint; paid: bigint };
async function outcomeOf(b: PlanBuy, thenBuy?: string | null): Promise<PlanBuyNow> {
  const [sale, moved, guarantee] = await Promise.all([
    b.order > 0n && !thenBuy ? tryRead<ExecResult>(D.order_engine, "order_result", [u64(b.order)]) : null,
    b.order > 0n && thenBuy ? tryRead<SwitchOrder>(D.auto_switch, "order", [u64(b.order)]) : null,
    b.position > 0n && Date.now() / 1000 > Number(b.expiry) ? tryRead<Position>(D.options_market, "position", [u64(b.position)]) : null,
  ]);
  return { ...b, fee: b.fee ?? 0n, sold: sale?.received ?? (moved?.status[0] === "Done" ? moved.usd - (moved.fee ?? 0n) : 0n), bought: moved?.received ?? 0n, paid: guarantee?.buyer_payout ?? 0n };
}
/** An account's auto-buy plans, newest first, each with the buys made so far. */
export async function plansOf(owner: string): Promise<(Plan & { buys: PlanBuyNow[] })[]> {
  const all = (await Promise.all([D.auto_buy_v1, D.auto_buy_v2, D.auto_buy_v3, D.auto_buy].filter(Boolean).map(async (contract) => {
    const n = Number(await read<bigint>(contract, "plan_count"));
    return (await readRecords<Plan>(contract, "Plan", n, "plan")).map((p) => ({ ...p, contract }));
  }))).flat();
  return Promise.all(
    all.filter((p) => p.owner === owner).reverse().map(async (p) => {
      const pages = await Promise.all(Array.from({ length: Math.ceil(p.runs_done / 50) }, (_, i) => read<PlanBuy[]>(p.contract, "runs", [u64(p.id), u32(i * 50), u32(50)])));
      return { ...p, buys: await Promise.all(pages.flat().map((b) => outcomeOf(b, p.terms.then_buy))) };
    }),
  );
}
export const planSolvency = () => read<[bigint, bigint]>(D.auto_buy, "solvency");

/** "When gold reaches this price, sell it and buy the bond token": one order of the auto-switch contract. */
export interface SwitchOrder {
  /** The auto-switch contract that holds it. */
  contract: string;
  id: bigint;
  owner: string;
  terms: { from: string; to: string; amount: bigint; trigger: bigint; above: boolean; max_slip_bps: number; deadline: bigint };
  status: [string];
  created_at: bigint;
  usd: bigint;
  fee?: bigint;
  received: bigint;
  executed_at: bigint;
}
/** An account's switch orders, newest first. */
export async function switchesOf(owner: string): Promise<SwitchOrder[]> {
  const all = (await Promise.all([D.auto_switch_v1, D.auto_switch_v2, D.auto_switch].filter(Boolean).map(async (contract) => {
    const n = Number(await read<bigint>(contract, "order_count"));
    return (await readRecords<SwitchOrder>(contract, "Order", n, "order")).map((o) => ({ ...o, contract }));
  }))).flat();
  return all.filter((o) => o.owner === owner).reverse();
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
