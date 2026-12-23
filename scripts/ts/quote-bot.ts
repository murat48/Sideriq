/**
 * Quote bot for the demo writer (TESTNET): keeps three live put offers per RWA
 * instrument (guaranteed prices: tight, balanced, light; LEVELS in
 * packages/sdk/src/pricing.ts) at a premium computed from the registry price,
 * the realized volatility and the time to expiry.
 *
 * Each round, per instrument and level:
 *   1. take the writer's newest live put closest to that level and price its own terms again;
 *   2. if it is missing, nearly sold out, close to expiry or >25% off, open a new
 *      one (about 30 days);
 *   3. cancel expired offers, put spreads (no longer quoted), and offers replaced at least
 *      30 minutes ago, which frees the unsold collateral. The delay lets orders already on
 *      their way from Arbitrum still find their offer. Sold positions are never touched.
 *
 * A put locks its full strike, and the registry caps one offer at 10,000 TESTUSD of collateral,
 * so the quantities are small.
 *
 * Volatility: the higher of the 20- and 60-day realized volatility of Yahoo
 * Finance daily closes, clamped per instrument. If unavailable, a fixed
 * fallback prices missing offers but never replaces a live one.
 * This is one writer using TEST tokens with a simple model, not market making.
 *
 *   node --experimental-strip-types scripts/ts/quote-bot.ts [--once] [--dry-run]
 *   WRITER=<cli identity>  QUOTE_MARGIN_BPS=<default 1000>
 */
import { rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { LEVELS, levelOf, nextExpiry, quotePremium, realizedVol, requoteReason } from "../../packages/sdk/src/pricing.ts";
import { addr, buildTx, cliKeypair, deployments, enumVal, explorer, i128, invokeOp, sendAndWait, server, sym, u64 } from "./lib.ts";

const d = deployments();
const once = process.argv.includes("--once");
const dry = process.argv.includes("--dry-run");
const writer = cliKeypair(process.env.WRITER ?? "sideriq-writer");
const ME = writer.publicKey();
const MARGIN_BPS = Number(process.env.QUOTE_MARGIN_BPS ?? "1000");
const POLL_MS = 5 * 60_000;
const GRACE_SECS = 30 * 60;
const DAYS = 30;

// tick: strike grid (7 dp); qty: units offered per level (7 dp); vol: [floor, cap, fallback]
const BOOK = [
  { id: "TGOLD", ticker: "GC=F", tick: 500_000_000n, qty: 25_000_000n, vol: [0.1, 0.6, 0.25] },
  { id: "TSILVER", ticker: "SI=F", tick: 5_000_000n, qty: 2_000_000_000n, vol: [0.2, 1.0, 0.5] },
  { id: "TEUR", ticker: "EURUSD=X", tick: 50_000n, qty: 90_000_000_000n, vol: [0.04, 0.25, 0.08] },
] as const;

interface Offer {
  id: bigint; writer: string; instrument: string; payoff: [string, bigint | bigint[], bigint?]; qty_total: bigint; qty_filled: bigint;
  premium_per_unit: bigint; expiry: bigint; valid_until: bigint; designated_buyer?: string; status: [string]; created_at: bigint; unit_scale: bigint;
}
const usd = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const log = (m: string) => console.log(`[quotes ${new Date().toISOString().slice(11, 19)}] ${m}`);

async function call(contract: string, fn: string, args: xdr.ScVal[], send = false) {
  const tx = await buildTx(writer, invokeOp(contract, fn, args));
  const s = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  const value = s.result?.retval ? scValToNative(s.result.retval) : undefined;
  if (!send) return { value, hash: "" };
  const a = rpc.assembleTransaction(tx, s).build();
  a.sign(writer);
  return { value, hash: (await sendAndWait(a)).hash };
}

const volCache = new Map<string, { vol: number; at: number }>();
async function volatility(b: (typeof BOOK)[number]): Promise<{ vol: number; sure: boolean }> {
  const c = volCache.get(b.id);
  if (c && Date.now() - c.at < 6 * 3600_000) return { vol: c.vol, sure: true };
  const [floor, cap, fallback] = b.vol;
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(b.ticker)}?range=6mo&interval=1d`, {
      headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const closes = ((await r.json()).chart.result[0].indicators.quote[0].close as (number | null)[]).filter((x): x is number => !!x);
    if (closes.length < 61) throw new Error(`only ${closes.length} closes`);
    const vol = Math.min(cap, Math.max(floor, realizedVol(closes.slice(-21)), realizedVol(closes.slice(-61))));
    volCache.set(b.id, { vol, at: Date.now() });
    return { vol, sure: true };
  } catch (e) {
    log(`${b.id}: volatility source failed (${(e as Error).message}); using ${c ? "the last value" : `fallback ${fallback}`}`);
    return c ? { vol: c.vol, sure: true } : { vol: fallback, sure: false };
  }
}

async function myOffers(): Promise<Offer[]> {
  const [n] = (await call(d.options_market, "counts", [])).value as [bigint, bigint];
  const out: Offer[] = [];
  for (let s = 1n; s <= n; s += 50n) out.push(...((await call(d.options_market, "offers", [u64(s), xdr.ScVal.scvU32(50)])).value as Offer[]));
  return out.filter((o) => o.writer === ME && o.status[0] === "Open" && !o.designated_buyer);
}

const strikes = (o: Offer): [bigint, bigint] => {
  const [kind, ...rest] = o.payoff;
  const v = rest.flat() as bigint[];
  return kind === "Put" ? [BigInt(v[0]), 0n] : [BigInt(v[0]), BigInt(v[1])];
};
const nearest = (v: bigint, tick: bigint) => ((v + tick / 2n) / tick) * tick;

async function round() {
  const now = Math.floor(Date.now() / 1000);
  const offers = await myOffers();
  for (const b of BOOK) {
    try {
      const mine = offers.filter((o) => o.instrument === b.id).sort((x, y) => Number(BigInt(y.id) - BigInt(x.id)));
      const live = mine.filter((o) => Number(o.valid_until) > now);
      const ref = await call(d.registry, "spot_price", [sym(b.id)]).catch(() => null);
      const spot = ref ? BigInt((ref.value as { price: bigint }).price) : null;
      // newest live put per level; without a price nothing can be ranked, so nothing is replaced
      const best: (Offer | undefined)[] = [undefined, undefined, undefined];
      if (spot) for (const o of live) if (o.payoff[0] === "Put") best[levelOf(b.id, strikes(o)[0], spot)] ??= o;
      const settled = best.every((o) => o && now - Number(o.created_at) > GRACE_SECS);

      for (const o of mine) {
        const expired = !live.includes(o);
        const lv = spot && o.payoff[0] === "Put" ? best[levelOf(b.id, strikes(o)[0], spot)] : undefined;
        const replaced = spot && !expired && (o.payoff[0] === "Put" ? lv !== o && now - Number(lv!.created_at) > GRACE_SECS : settled);
        if (!expired && !replaced) continue;
        if (dry) { log(`${b.id}: would cancel #${o.id} (${expired ? "expired" : "replaced"})`); continue; }
        const r = await call(d.options_market, "cancel_offer", [addr(ME), u64(o.id)], true);
        log(`${b.id}: cancelled #${o.id} (${expired ? "expired" : "replaced"}), ${usd(BigInt(r.value as bigint))} TESTUSD freed`);
      }
      if (!spot) { log(`${b.id}: no fresh reference price, not quoting`); continue; }

      const { vol, sure } = await volatility(b);
      for (const [i, ratio] of LEVELS[b.id].entries()) {
        const cur = best[i];
        let why: string | null = "no live offer";
        if (cur) {
          const [high, low] = strikes(cur);
          const fair = quotePremium({ spot, high, low, secs: Number(cur.expiry) - now, vol, marginBps: MARGIN_BPS });
          why = requoteReason({
            premium: BigInt(cur.premium_per_unit), fair, target: b.qty, movePct: 25n,
            remaining: BigInt(cur.qty_total) - BigInt(cur.qty_filled), validSecs: Number(cur.valid_until) - now,
          });
          if (!why) continue;
          if (!sure && why.startsWith("fair premium")) continue; // never reprice on the fallback volatility
          why = `#${cur.id} ${why}: asks ${usd(BigInt(cur.premium_per_unit))}, fair ${usd(fair)}`;
        }
        const strike = nearest(BigInt(Math.round(Number(spot) * ratio)), b.tick);
        const expiry = nextExpiry(now, DAYS);
        const premium = quotePremium({ spot, high: strike, low: 0n, secs: expiry - now, vol, marginBps: MARGIN_BPS });
        const text = `${b.id}: guaranteed ${usd(strike)} x ${usd(b.qty)}, premium ${usd(premium)} (${((Number(premium) / Number(spot)) * 100).toFixed(2)}%), price ${usd(spot)}, vol ${(vol * 100).toFixed(0)}% [${why}]`;
        if (dry) { log(`would offer ${text}`); continue; }
        const r = await call(d.options_market, "create_offer", [
          addr(ME), sym(b.id), enumVal("Put", i128(strike)), i128(b.qty), i128(premium),
          u64(expiry), u64(expiry - 86400), xdr.ScVal.scvVoid(),
        ], true);
        log(`offer #${r.value} ${text} -> ${explorer(r.hash)}`);
      }
    } catch (e) {
      log(`${b.id}: ${(e as Error).message}`);
    }
  }
}

log(`writer ${ME}${dry ? " (dry run)" : ""}; margin ${MARGIN_BPS} bps`);
for (;;) {
  await round().catch((e) => log(`round failed: ${(e as Error).message}; retrying`));
  if (once) break;
  await new Promise((r) => setTimeout(r, POLL_MS));
}
