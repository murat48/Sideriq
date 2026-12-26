/**
 * The auto-buy part of the order bot: makes the next buy of every plan that is due.
 *
 * For each due plan it picks an offer (only if the plan asks for a guarantee) and a money split within the owner's terms
 * (packages/sdk/src/plan.ts), simulates `run` on every venue and sends the one that buys the
 * most. The contract checks everything again. If the market is closed, a pool is too expensive or
 * a guarantee was asked for and none fits, nothing is sent and the plan simply waits.
 */
import { rpc, xdr } from "@stellar/stellar-sdk";

import { FEE_BPS, planOffers, planSpend, planSplit, type PlanOffer, type PlanTerms } from "../../packages/sdk/src/plan.ts";
import { addr, deployments, explorer, i128, sendAndWait, struct, sym, u64 } from "./lib.ts";
import type { Keeper } from "./keeper-core.ts";

const d = deployments();
const REASONS: Record<string, string> = {
  "1": "plans are paused", "3": "the plan has ended", "4": "not due yet", "9": "the pool is more expensive than the plan allows",
  "10": "the guarantee costs more than the plan allows", "11": "the guarantee does not fit the plan",
};

interface Plan {
  id: bigint; owner: string; instrument: string; remaining: bigint; runs_done: number; next_run: bigint; status: [string];
  terms: { [K in keyof PlanTerms]: bigint | number | string | boolean | null };
}
type Sim = Awaited<ReturnType<Keeper["sim"]>>;
interface Ctx {
  k: Keeper;
  log: (m: string) => void;
  send: (s: Sim) => Promise<string>;
  venuesFor: (instrument: string) => string[];
  maxFee: number;
}
const n4 = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const ended = new Set<string>();
/** Earlier plans keep running in the contract that holds them: v1 has no fee, v2 no second asset, v3 needs a guarantee for every purchase. */
const CONTRACTS = [[d.auto_buy_v1, 0], [d.auto_buy_v2, FEE_BPS], [d.auto_buy_v3, FEE_BPS], [d.auto_buy, FEE_BPS]].filter(([c]) => c) as [string, number][];
const token = (instrument: string) => d[instrument.toLowerCase()];

async function openOffers(k: Keeper): Promise<PlanOffer[]> {
  const [n] = (await k.sim(d.options_market, "counts", [])).value as [bigint, bigint];
  const starts = Array.from({ length: Math.ceil(Number(n) / 50) }, (_, i) => i * 50 + 1);
  const pages = await Promise.all(starts.map((s) => k.sim(d.options_market, "offers", [u64(s), xdr.ScVal.scvU32(50)])));
  return pages.flatMap((p) => p.value as PlanOffer[]).filter((o) => o.status[0] === "Open");
}

/** The terms as the contract's struct. */
export const termsVal = (t: PlanTerms) => struct({
  daily: i128(t.daily), runs: xdr.ScVal.scvU32(t.runs), interval: u64(t.interval), with_put: xdr.ScVal.scvBool(t.with_put),
  min_strike_bps: xdr.ScVal.scvU32(t.min_strike_bps), max_premium_bps: xdr.ScVal.scvU32(t.max_premium_bps),
  term_min: u64(t.term_min), term_max: u64(t.term_max), max_dev_bps: xdr.ScVal.scvU32(t.max_dev_bps), max_price: i128(t.max_price),
  take_profit_bps: xdr.ScVal.scvU32(t.take_profit_bps), then_buy: t.then_buy ? sym(t.then_buy) : xdr.ScVal.scvVoid(),
});

/** What the test scripts need to run the bot's rounds themselves. Pass the bot's own key, never the plan owner's: the point is that the owner signs once. */
export const testCtx = (k: Keeper): Ctx => ({
  k, log: (m) => console.log("  " + m), maxFee: 30,
  venuesFor: (instrument) => ["soroswap_adapter", ...(instrument === "TGOLDSIM" ? [] : ["aquarius_adapter"]), ...(instrument === "TGOLD" ? ["test_amm"] : [])].filter((v) => d[v]),
  send: async (s) => {
    const a = rpc.assembleTransaction(s.tx, s.s as rpc.Api.SimulateTransactionSuccessResponse).build();
    a.sign(k.kp);
    return (await sendAndWait(a)).hash;
  },
});

export async function planRound(ctx: Ctx) {
  for (const [contract, feeBps] of CONTRACTS) await roundOf(ctx, contract, feeBps);
}

async function roundOf({ k, log, send, venuesFor, maxFee }: Ctx, contract: string, feeBps: number) {
  const old = contract === d.auto_buy_v1 ? "v1 " : contract === d.auto_buy_v2 ? "v2 " : contract === d.auto_buy_v3 ? "v3 " : "";
  const count = Number((await k.sim(contract, "plan_count", [])).value);
  const ids = Array.from({ length: count }, (_, i) => i + 1).filter((id) => !ended.has(`${contract}:${id}`));
  const due: Plan[] = [];
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < ids.length; i += 8)
    await Promise.all(ids.slice(i, i + 8).map(async (id) => {
      const p = (await k.sim(contract, "plan", [u64(id)])).value as Plan;
      if (p.status[0] !== "Active") ended.add(`${contract}:${id}`);
      else if (now >= Number(p.next_run) + 6) due.push(p); // the ledger clock trails wall time
    }));
  if (!due.length) return;
  const offers = due.some((p) => p.terms.with_put !== false) ? await openOffers(k) : [];
  // one at a time: every transaction uses this key's next sequence number
  for (const p of due.sort((a, b) => Number(a.id - b.id))) await buy(p, offers).catch((e) => log(`${old}plan #${p.id}: ${(e as Error).message.slice(0, 160)}; retrying`));

  async function buy(p: Plan, offers: PlanOffer[]) {
    const t = Object.fromEntries(Object.entries({ ...p.terms, with_put: p.terms.with_put ?? true }).map(([key, v]) => [key, key === "then_buy" ? (v ?? null) : key === "with_put" ? v : key === "daily" || key === "max_price" ? BigInt(v as bigint) : Number(v)])) as unknown as PlanTerms;
    const wait = (why: string) => log(`${old}plan #${p.id} (${n4(t.daily)} TESTUSD of ${p.instrument}): waiting, ${why}`);
    const ref = await k.sim(d.registry, "spot_price", [sym(p.instrument)]).catch(() => null);
    if (!ref) return wait("no live market price");
    const spot = BigInt((ref.value as { price: bigint }).price);
    let why = "no guarantee on sale fits the plan";
    const tries = await Promise.all(venuesFor(p.instrument).map(async (venue) => {
      try {
        const out = BigInt((await k.sim(d[venue], "quote_exact_in", [addr(d.testusd), addr(token(p.instrument)), i128(t.daily)])).value as bigint);
        const offer = t.with_put ? planOffers(offers, p.instrument, t, spot, out + out / 100n, now)[0] : null;
        if (offer === undefined) return null;
        const spotIn = offer ? planSplit(t, out, BigInt(offer.premium_per_unit), feeBps) : planSpend(t.daily, feeBps);
        if (spotIn === null) {
          why = REASONS["10"];
          return null;
        }
        const args: xdr.ScVal[] = [u64(p.id), addr(d[venue]), u64(offer?.id ?? 0), i128(spotIn)];
        const s = await k.sim(contract, "run", args);
        const fee = Number((s.s as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee) / 1e7;
        if (fee > maxFee) {
          why = `network fee ${fee.toFixed(0)} XLM is too high`;
          return null;
        }
        return { venue, s, r: s.value as Record<string, bigint> };
      } catch (e) {
        const code = (e as Error).message.match(/Error\(Contract, #(\d+)\)/)?.[1];
        why = (code && REASONS[code]) ?? (e as Error).message.slice(0, 120);
        return null;
      }
    }));
    const best = tries.filter((x) => x !== null).sort((a, b) => (b.r.received > a.r.received ? 1 : -1))[0];
    if (!best) return wait(why);
    const hash = await send(best.s);
    const r = best.r;
    log(`${old}plan #${p.id}: buy ${Number(p.runs_done) + 1}/${t.runs} on ${best.venue}: ${n4(r.spent)} TESTUSD -> ${n4(r.received)} ${p.instrument}${r.position ? `, guaranteed at ${n4(r.strike)} until ${new Date(Number(r.expiry) * 1000).toISOString().slice(0, 10)}` : ""}${r.order ? `, ${t.then_buy ? `switch to ${t.then_buy}` : "sell order"} #${r.order}` : ""} -> ${explorer(hash)}`);
  }
}
