"use client";
import { D, VENUES } from "./config";
import { hasMarket, marketPrices, type MarketPrice } from "./marketPrice";
import { productById } from "./products";
import { ammQuote, priceAt, recentPrices, spotPrice } from "./protocol";

const S7 = 10_000_000n;

export interface PriceNow {
  id: string;
  /** Per unit, 7 decimals: what the metal is worth. */
  price: bigint;
  t: number; // seconds
  /** market: Reflector on mainnet. oracle: the testnet oracle the contracts use. pools: neither answered. */
  from: "market" | "oracle" | "pools";
  /** What the testnet contracts use right now; null while their price is too old. */
  chain: bigint | null;
  /** The market price has been exactly the same for two hours: the market is most likely closed. */
  still?: boolean;
}

/** True when the testnet contracts work with a price clearly (over 0.5%) away from the market's. */
export const apart = (p: PriceNow | null | undefined) => {
  if (!p?.chain || p.from !== "market") return false;
  const d = p.chain > p.price ? p.chain - p.price : p.price - p.chain;
  return d * 200n > p.price;
};

/** Several cards ask for the same price at once: they share one request for `ms`. */
function shared<T>(ms: number, load: (id: string) => Promise<T>) {
  const last = new Map<string, { at: number; value: Promise<T> }>();
  return (id: string) => {
    const hit = last.get(id);
    if (hit && Date.now() - hit.at < ms) return hit.value;
    const value = load(id);
    last.set(id, { at: Date.now(), value });
    // a failed read is not kept: the next one asks again
    value.then((v) => v === null && last.delete(id), () => last.delete(id));
    return value;
  };
}
/** The last market price read, used for up to 30 minutes while the public mainnet RPC does not answer. */
const lastMarket = new Map<string, MarketPrice & { still: boolean }>();
async function market(id: string) {
  if (!hasMarket(id)) return null;
  const now = Math.floor(Date.now() / 1000), hours = [1, 2].map((h) => now - (now % 300) - h * 3600);
  const r = await marketPrices(id, hours).catch(() => null);
  const m = r?.last ? { ...r.last, still: r.past.length === hours.length && r.past.every((o) => o.price === r.last!.price) } : null;
  if (m) lastMarket.set(id, m);
  const kept = m ?? lastMarket.get(id);
  return kept && (m || Date.now() / 1000 - kept.t < 1800) ? kept : null;
}

/** The contracts' price; a busy public RPC is asked a second time before giving up. */
const chainPrice = (id: string) => spotPrice(id).catch(() => new Promise((r) => setTimeout(r, 1_500)).then(() => spotPrice(id))).catch(() => null);

/** The real market price where there is one; else the testnet oracle's, else the pools'. Null if nothing can be read. */
export const priceNow = shared(20_000, async (id: string): Promise<PriceNow | null> => {
  const [real, spot] = await Promise.all([market(id), chainPrice(id)]);
  const chain = spot?.price ?? null;
  if (real) return { id, ...real, from: "market", chain };
  if (spot) return { id, price: spot.price, t: Number(spot.timestamp), from: "oracle", chain };
  const token = productById(id)?.token;
  if (!token) return null;
  const pay = 10n * S7;
  const outs = await Promise.all(VENUES.filter((v) => v.key !== "test_amm").map((v) => ammQuote(D.testusd, token, pay, v.adapter).catch(() => 0n)));
  const best = outs.reduce((a, b) => (b > a ? b : a), 0n);
  return best > 0n ? { id, price: (pay * S7) / best, t: Math.floor(Date.now() / 1000), from: "pools", chain } : null;
});

export interface PricePoint {
  t: number; // seconds
  price: number; // 7 decimals
}

/** The simulated price of the FIXTURE product repeats every 10 minutes: its chart shows this many seconds. */
export const SIM_WINDOW = 20 * 60;

/**
 * Hourly prices from the same source as `priceNow`. The oracle keeps about a day, so the hours this browser has already read
 * are remembered (10 days): with regular visits the line covers the whole plan.
 */
export const priceHistory = (id: string) => (productById(id)?.fixture ? recentPrices(id, SIM_WINDOW) : marketHistory(id));
const marketHistory = shared(300_000, async (id: string): Promise<PricePoint[]> => {
  const key = `sideriq.market.${id}`;
  const now = Math.floor(Date.now() / 1000);
  const known = new Map<number, number>();
  try {
    for (const [t, p] of JSON.parse(localStorage.getItem(key) ?? "[]") as [number, number][]) if (t > now - 10 * 86_400) known.set(t, p);
  } catch {
    /* unreadable: read again */
  }
  const hour = now - (now % 3600);
  const missing = Array.from({ length: 24 }, (_, i) => hour - i * 3600).filter((t) => !known.has(t));
  if (hasMarket(id)) {
    if (missing.length) for (const r of (await marketPrices(id, missing)).past) known.set(r.t, Number(r.price));
  } else
    // a few at a time: the public RPC refuses bursts
    for (let i = 0; i < missing.length; i += 6)
      for (const r of await Promise.all(missing.slice(i, i + 6).map((t) => priceAt(id, t).catch(() => null)))) if (r) known.set(r.t, Number(r.price));
  const all = [...known].sort((a, b) => a[0] - b[0]);
  try {
    localStorage.setItem(key, JSON.stringify(all));
  } catch {
    /* storage full or blocked: the chart still works */
  }
  return all.map(([t, price]) => ({ t, price }));
});
