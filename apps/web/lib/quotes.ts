"use client";
import { useEffect, useState } from "react";
import { expiryOn, nextExpiry, termOf } from "@sideriq/sdk";
import { useAsync } from "@/components/ui";
import { S7 } from "./format";
import { putLevels, type Terms } from "./guarantee";
import type { Offer } from "./protocol";

const DAY = 86400;
export const MAX_COLLATERAL = 10_000n * S7; // registry cap per offer
const nowS = () => Math.floor(Date.now() / 1000);
const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** The day the user picked ("YYYY-MM-DD"), a week ahead to begin with. Set after mount: the page itself is prerendered. */
export function useGuaranteeDate() {
  const [date, setDate] = useState("");
  useEffect(() => setDate(iso(nextExpiry(nowS(), 7))), []);
  const at = date ? Date.parse(`${date}T15:00:00Z`) / 1000 : NaN;
  const min = date ? iso(nowS() + DAY) : "";
  const max = date ? iso(nowS() + 86 * DAY) : "";
  const valid = !!date && date >= min && date <= max;
  return { date, setDate, min, max, valid, expiry: valid ? expiryOn(at) : null, presets: () => [7, 30, 85, 1].map((d) => iso(nextExpiry(nowS(), d))) };
}
export type GuaranteeDate = ReturnType<typeof useGuaranteeDate>;

/**
 * The three guaranteed prices for one date: quoted on request by the writer's bot, or, without
 * it, the offers already on chain whose length is closest. `any` is false in that second case.
 */
export function useQuotes(q: { product: string; expiry: number | null; offers: Offer[] | null; spot: bigint | null; need: bigint; validFor?: number }) {
  const live = useAsync(async () => {
    if (!q.expiry) return null;
    const r = await fetch(`/api/quote?product=${q.product}&expiry=${q.expiry}`);
    if (!r.ok) return { key: `${q.product}:${q.expiry}`, levels: null };
    const j = (await r.json()) as { levels: { strike: string; premium: string }[] };
    return { key: `${q.product}:${q.expiry}`, levels: j.levels.map((l) => ({ strike: BigInt(l.strike), premium: BigInt(l.premium) })) };
  }, [q.product, q.expiry], 30_000);
  const got = live.data && live.data.key === `${q.product}:${q.expiry}` ? live.data : null;
  let levels: (Terms | null)[] = [null, null, null];
  if (got?.levels)
    levels = got.levels.map((l) =>
      (q.need * l.strike) / S7 > MAX_COLLATERAL ? null : { payoff: ["Put", l.strike], premium_per_unit: l.premium, expiry: BigInt(q.expiry!), offer: null });
  else if ((got || live.error) && q.expiry)
    levels = putLevels(q.offers, q.product, q.spot, q.need, termOf(q.expiry - nowS()), q.validFor)
      .map((o) => o && { payoff: ["Put", o.payoff[1]], premium_per_unit: o.premium_per_unit, expiry: o.expiry, offer: o });
  return { levels, any: !!got?.levels, loading: !!q.expiry && !got && !live.error, refresh: live.refresh };
}

/** Whether this server reaches the demo bot; a hosted website does not. Null until known. */
export const useDemoBot = () => useAsync(async () => (await fetch("/api/quote?product=TGOLDSIM&expiry=0")).status !== 503, []).data;

/** Asks the demo bot to protect this listing (`protect`), or to list a little demo gold itself (`list`). */
export async function askDemoBot(q: { protect: string } | { list: true }): Promise<bigint> {
  const r = await fetch("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(q) });
  const j = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!r.ok || !j.id) throw new Error(`The demo bot did not do it: ${j.error ?? `error ${r.status}`}`);
  return BigInt(j.id);
}

/** The on-chain offer behind these terms; opens one for exactly `qty` when they were quoted on request. */
export async function secureOffer(product: string, t: Terms, qty: bigint, buyer: string | null, onStatus: (s: string) => void): Promise<bigint> {
  if (t.offer) return t.offer.id;
  onStatus("Reserving your guaranteed price…");
  const r = await fetch("/api/quote", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ product, expiry: String(t.expiry), strike: String(t.payoff[1]), premium: String(t.premium_per_unit), qty: String(qty), ...(buyer ? { buyer } : {}) }),
  });
  const j = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!r.ok || !j.id) throw new Error(`The guaranteed price could not be reserved: ${j.error ?? `error ${r.status}`}`);
  return BigInt(j.id);
}
