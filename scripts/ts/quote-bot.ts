/**
 * Quote bot for the demo writer (TESTNET): keeps nine live put offers per RWA
 * instrument (guaranteed prices: tight, balanced, light, each for about a week, a month
 * and three months; LEVELS and TERMS in packages/sdk/src/pricing.ts) at a premium computed from the registry price,
 * the realized volatility and the time to expiry.
 *
 * Each round, per instrument, term and level:
 *   1. take the writer's newest live put of that term closest to that level and price its own terms again;
 *      An offer settles on the oracles the instrument had when it was opened: after the registry
 *      changes them, older offers are cancelled at once and replaced;
 *   2. if it is missing, nearly sold out, close to expiry or >25% off (>50% for a week,
 *      whose small premium moves fast), open a new one;
 *   3. cancel expired offers, put spreads (no longer quoted), and offers replaced at least
 *      30 minutes ago, which frees the unsold collateral. The delay lets orders already on
 *      their way from Arbitrum still find their offer. Sold positions are never touched.
 *
 * It also quotes any other date on request (http://127.0.0.1:3199, reached through the web
 * app's /api/quote): GET returns the three guaranteed prices for a date, POST opens an offer
 * for exactly the quantity asked. Such an offer is open for minutes, not days, and is cancelled
 * once that time is over.
 *
 * Listings of Demo gold (FIXTURE price) that nobody took within TAKE_AFTER seconds are taken by the bot
 * without being asked: it sees them on chain, so somebody alone can try them on a website that cannot
 * reach this computer. Real products are never taken this way.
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
import { createServer } from "node:http";
import { StrKey, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { LEVELS, TERMS, expiryOn, levelOf, nextExpiry, quotePremium, realizedVol, requoteReason, termOf } from "../../packages/sdk/src/pricing.ts";
import { addr, buildTx, cliKeypair, deployments, enumVal, explorer, i128, invokeOp, retryRead, sendAndWait, server, struct, sym, u64 } from "./lib.ts";

const d = deployments();
const once = process.argv.includes("--once");
const dry = process.argv.includes("--dry-run");
const writer = cliKeypair(process.env.WRITER ?? "sideriq-writer");
const ME = writer.publicKey();
const MARGIN_BPS = Number(process.env.QUOTE_MARGIN_BPS ?? "1000");
const POLL_MS = 5 * 60_000;
const GRACE_SECS = 30 * 60;
const MAIN_TERM = 1; // the month gets the full quantity, the other terms `side`

// tick: strike grid (7 dp); qty/side: units offered per level (7 dp); vol: [floor, cap, fallback]
const BOOK = [
  { id: "TGOLD", ticker: "GC=F", tick: 500_000_000n, qty: 25_000_000n, side: 10_000_000n, vol: [0.1, 0.6, 0.25] },
  { id: "TSILVER", ticker: "SI=F", tick: 5_000_000n, qty: 2_000_000_000n, side: 800_000_000n, vol: [0.2, 1.0, 0.5] },
  { id: "TEUR", ticker: "EURUSD=X", tick: 50_000n, qty: 90_000_000_000n, side: 30_000_000_000n, vol: [0.04, 0.25, 0.08] },
  // SHY: a fund of short US Treasuries, the closest daily price history to USTRY
  { id: "TBOND", ticker: "SHY", tick: 10_000n, qty: 30_000_000_000n, side: 15_000_000_000n, vol: [0.01, 0.1, 0.02] },
] as const;

interface Offer {
  id: bigint; writer: string; instrument: string; payoff: [string, bigint | bigint[], bigint?]; qty_total: bigint; qty_filled: bigint;
  premium_per_unit: bigint; expiry: bigint; valid_until: bigint; designated_buyer?: string; status: [string]; created_at: bigint; unit_scale: bigint; oracle: { feeds: { oracle: string }[] };
}
const usd = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const log = (m: string) => console.log(`[quotes ${new Date().toISOString().slice(11, 19)}] ${m}`);

async function call(contract: string, fn: string, args: xdr.ScVal[], submit = false) {
  const tx = await buildTx(writer, invokeOp(contract, fn, args));
  const s = await retryRead(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  const value = s.result?.retval ? scValToNative(s.result.retval) : undefined;
  if (!submit) return { value, hash: "" };
  const a = rpc.assembleTransaction(tx, s).build();
  a.sign(writer);
  return { value, hash: (await sendAndWait(a)).hash };
}
// one transaction at a time: a requested offer and the regular round share the writer's sequence number
let queue: Promise<unknown> = Promise.resolve();
function send(contract: string, fn: string, args: xdr.ScVal[]) {
  const r = queue.then(() => call(contract, fn, args, true));
  queue = r.catch(() => {});
  return r;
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
  return out.filter((o) => o.writer === ME && o.status[0] === "Open" && (!o.designated_buyer || onRequest(o)));
}
/** Opened for one request: short-lived, never counted as a standing offer. */
const onRequest = (o: Offer) => Number(o.valid_until) - Number(o.created_at) <= 2 * 3600;

const strikes = (o: Offer): [bigint, bigint] => {
  const [kind, ...rest] = o.payoff;
  const v = rest.flat() as bigint[];
  return kind === "Put" ? [BigInt(v[0]), 0n] : [BigInt(v[0]), BigInt(v[1])];
};
const nearest = (v: bigint, tick: bigint) => ((v + tick / 2n) / tick) * tick;

async function round() {
  const now = Math.floor(Date.now() / 1000);
  const all = await myOffers();
  for (const o of all.filter((x) => onRequest(x) && Number(x.valid_until) + 60 < now)) {
    if (dry) continue;
    await send(d.options_market, "cancel_offer", [addr(ME), u64(o.id)])
      .then((r) => log(`${o.instrument}: closed requested offer #${o.id}, ${usd(BigInt(r.value as bigint))} TESTUSD freed`))
      .catch((e) => log(`#${o.id}: ${(e as Error).message}`));
  }
  const offers = all.filter((o) => !onRequest(o));
  for (const b of BOOK) {
    try {
      const feeds = (x: { oracle: { feeds: { oracle: string }[] } }) => x.oracle.feeds.map((f) => f.oracle).join();
      const policy = feeds((await call(d.registry, "instrument", [sym(b.id)])).value as Pick<Offer, "oracle">);
      const ours = offers.filter((o) => o.instrument === b.id).sort((x, y) => Number(BigInt(y.id) - BigInt(x.id)));
      const mine = ours.filter((o) => feeds(o) === policy);
      for (const o of ours.filter((x) => feeds(x) !== policy)) {
        if (dry) { log(`${b.id}: would cancel #${o.id} (old price source)`); continue; }
        const r = await send(d.options_market, "cancel_offer", [addr(ME), u64(o.id)]);
        log(`${b.id}: cancelled #${o.id} (old price source), ${usd(BigInt(r.value as bigint))} TESTUSD freed`);
      }
      const live = mine.filter((o) => Number(o.valid_until) > now);
      const ref = await call(d.registry, "spot_price", [sym(b.id)]).catch(() => null);
      const spot = ref ? BigInt((ref.value as { price: bigint }).price) : null;
      // newest live put per term and level; without a price nothing can be ranked, so nothing is replaced
      const slot = (o: Offer) => termOf(Number(o.expiry) - Number(o.created_at)) * 3 + levelOf(b.id, strikes(o)[0], spot!);
      const best: (Offer | undefined)[] = Array(TERMS.length * 3).fill(undefined);
      if (spot) for (const o of live) if (o.payoff[0] === "Put") best[slot(o)] ??= o;
      const settled = best.every((o) => o && now - Number(o.created_at) > GRACE_SECS);

      for (const o of mine) {
        const expired = !live.includes(o);
        const lv = spot && o.payoff[0] === "Put" ? best[slot(o)] : undefined;
        const replaced = spot && !expired && (o.payoff[0] === "Put" ? lv !== o && now - Number(lv!.created_at) > GRACE_SECS : settled);
        if (!expired && !replaced) continue;
        if (dry) { log(`${b.id}: would cancel #${o.id} (${expired ? "expired" : "replaced"})`); continue; }
        const r = await send(d.options_market, "cancel_offer", [addr(ME), u64(o.id)]);
        log(`${b.id}: cancelled #${o.id} (${expired ? "expired" : "replaced"}), ${usd(BigInt(r.value as bigint))} TESTUSD freed`);
      }
      if (!spot) { log(`${b.id}: no fresh reference price, not quoting`); continue; }

      const { vol, sure } = await volatility(b);
      for (let i = 0; i < best.length; i++) {
        const term = Math.floor(i / 3);
        const ratio = LEVELS[b.id][i % 3];
        const target = term === MAIN_TERM ? b.qty : b.side;
        const cur = best[i];
        let why: string | null = "no live offer";
        if (cur) {
          const [high, low] = strikes(cur);
          const fair = quotePremium({ spot, high, low, secs: Number(cur.expiry) - now, vol, marginBps: MARGIN_BPS });
          why = requoteReason({
            premium: BigInt(cur.premium_per_unit), fair, target, movePct: term === 0 ? 50n : 25n,
            // the weekly offers also serve the auto-buy plans, whose guarantees run about a week
            minValid: (term === 0 ? 4 : 2) * 86400,
            remaining: BigInt(cur.qty_total) - BigInt(cur.qty_filled), validSecs: Number(cur.valid_until) - now,
          });
          if (!why) continue;
          if (!sure && why.startsWith("fair premium")) continue; // never reprice on the fallback volatility
          // tiny premiums move by large percentages: ignore changes under 0.02% of the price
          const gap = fair - BigInt(cur.premium_per_unit);
          if (why.startsWith("fair premium") && (gap < 0n ? -gap : gap) * 5_000n < spot) continue;
          why = `#${cur.id} ${why}: asks ${usd(BigInt(cur.premium_per_unit))}, fair ${usd(fair)}`;
        }
        const strike = nearest(BigInt(Math.round(Number(spot) * ratio)), b.tick);
        const expiry = nextExpiry(now, TERMS[term]);
        const premium = quotePremium({ spot, high: strike, low: 0n, secs: expiry - now, vol, marginBps: MARGIN_BPS });
        const text = `${b.id}: guaranteed ${usd(strike)} x ${usd(target)} until ${new Date(expiry * 1000).toISOString().slice(0, 10)}, premium ${usd(premium)} (${((Number(premium) / Number(spot)) * 100).toFixed(2)}%), price ${usd(spot)}, vol ${(vol * 100).toFixed(0)}% [${why}]`;
        if (dry) { log(`would offer ${text}`); continue; }
        const r = await send(d.options_market, "create_offer", [
          addr(ME), sym(b.id), enumVal("Put", i128(strike)), i128(target), i128(premium),
          u64(expiry), u64(expiry - 86400), xdr.ScVal.scvVoid(),
        ]);
        log(`offer #${r.value} ${text} -> ${explorer(r.hash)}`);
      }
    } catch (e) {
      log(`${b.id}: ${(e as Error).message}`);
    }
  }
}

// ----- quotes on request -------------------------------------------------------
const MAX_COLLATERAL = 100_000_000_000n; // registry cap per offer: 10,000 TESTUSD
const SLACK = 103n; // % the fair premium may have risen since the buyer saw the price
const PER_HOUR = 60;
let hour = 0, opened = 0;

async function terms(product: string, expiry: number) {
  const now = Math.floor(Date.now() / 1000);
  const b = BOOK.find((x) => x.id === product);
  if (!b) throw new Error("unknown product");
  if (!Number.isInteger(expiry) || expiry !== expiryOn(expiry) || expiry < now + 2 * 3600 || expiry > now + 89 * 86400) throw new Error("no prices on that date");
  const spot = BigInt(((await call(d.registry, "spot_price", [sym(b.id)])).value as { price: bigint }).price);
  const { vol } = await volatility(b);
  const premium = (strike: bigint) => quotePremium({ spot, high: strike, low: 0n, secs: expiry - now, vol, marginBps: MARGIN_BPS });
  return { b, now, spot, premium, strikes: LEVELS[b.id].map((r) => nearest(BigInt(Math.round(Number(spot) * r)), b.tick)) };
}

async function openRequested(q: Record<string, string>) {
  const expiry = Number(q.expiry), strike = BigInt(q.strike), qty = BigInt(q.qty), seen = BigInt(q.premium);
  const t = await terms(q.product, expiry);
  if (strike <= 0n || strike > t.spot || strike % t.b.tick !== 0n) throw new Error("this guaranteed price is no longer offered; look at the new prices");
  if (qty <= 0n || (qty * strike) / 10_000_000n > MAX_COLLATERAL) throw new Error("the amount is too large for one guarantee");
  if (q.buyer && !StrKey.isValidContract(q.buyer) && !StrKey.isValidEd25519PublicKey(q.buyer)) throw new Error("bad buyer address");
  const fair = t.premium(strike);
  if (fair * 100n > seen * SLACK + 100n) throw new Error("the price just changed; look at the new cost and try again");
  const h = Math.floor(Date.now() / 3600_000);
  if (h !== hour) [hour, opened] = [h, 0];
  if (++opened > PER_HOUR) throw new Error("too many requests, try again later");
  const premium = seen < fair ? seen : fair; // never more than the buyer saw
  // for a buyer on Stellar: reserved, 10 minutes. An order from Ethereum needs its hour to arrive.
  const until = t.now + (q.buyer ? 10 : 75) * 60;
  const r = await send(d.options_market, "create_offer", [
    addr(ME), sym(t.b.id), enumVal("Put", i128(strike)), i128(qty), i128(premium), u64(expiry), u64(until), q.buyer ? addr(q.buyer) : xdr.ScVal.scvVoid(),
  ]);
  log(`offer #${r.value} on request: ${t.b.id} ${usd(strike)} x ${usd(qty)} until ${new Date(expiry * 1000).toISOString().slice(0, 10)}, premium ${usd(premium)} -> ${explorer(r.hash)}`);
  return { id: String(r.value), premium: String(premium) };
}

// ----- shared gains: the bot stands in for the other person --------------------
interface Deal { id: bigint; owner: string; seller?: string | null; status: [string]; created_at: bigint; terms: { instrument: string; qty: bigint; loss_bps: number; cover_bps: number; keep_bps: number; share_bps: number; expiry: bigint; valid_until: bigint } }
const MAX_TAKE = 5_000_000_000n; // the bot protects at most 500 dollars per listing
const spotOf = async (product: string) => BigInt(((await call(d.registry, "spot_price", [sym(product)])).value as { price: bigint }).price);
const oneAtATime = new Map<string, Promise<{ id: string }>>();
function shared(key: string, f: () => Promise<{ id: string }>) {
  if (!oneAtATime.has(key)) {
    const h = Math.floor(Date.now() / 3600_000);
    if (h !== hour) [hour, opened] = [h, 0];
    if (++opened > PER_HOUR) throw new Error("too many requests, try again later");
    oneAtATime.set(key, f().finally(() => oneAtATime.delete(key)));
  }
  return oneAtATime.get(key)!;
}

/** Takes the risk of somebody's listing, if it follows the page's rule and is small. */
async function takeListing(id: bigint) {
  const x = (await call(d.gain_share, "deal", [u64(id)])).value as Deal;
  const t = x.terms;
  if (x.status[0] !== "Open") throw new Error("this listing is no longer open");
  const even = t.loss_bps === 0 && t.cover_bps === 5_000 && t.keep_bps === 0; // every gain and loss half and half
  const limit = t.loss_bps >= 100 && t.cover_bps === 10_000 && t.keep_bps <= t.loss_bps;
  if (t.share_bps !== 5_000 || !(even || limit)) throw new Error("the demo bot takes only the listings this page makes");
  const spot = await spotOf(t.instrument);
  if ((t.qty * spot) / 10_000_000n > MAX_TAKE) throw new Error(`the demo bot protects at most $${Number(MAX_TAKE) / 1e7} at once`);
  const r = await send(d.gain_share, "accept", [addr(ME), u64(id), i128((MAX_TAKE * 105n) / 100n)]);
  log(`shared gain #${id}: the bot protects ${usd(t.qty)} ${t.instrument} from ${usd(BigInt((r.value as { start_price: bigint }).start_price))} -> ${explorer(r.hash)}`);
  return { id: String(id) };
}

/** Lists a little demo gold (FIXTURE price) for about 7 minutes, so that somebody alone can try the other side. */
let listed: { id: string; until: number } | null = null;
async function listDemoGold() {
  const now = Math.floor(Date.now() / 1000);
  if (listed && listed.until - now > 180 && ((await call(d.gain_share, "deal", [u64(BigInt(listed.id))])).value as Deal).status[0] === "Open") return { id: listed.id };
  const qty = nearest((2_000_000_000n * 10_000_000n) / (await spotOf("TGOLDSIM")), 100_000n);
  const expiry = Math.ceil((now + 420) / 30) * 30; // the simulated price has a record every 30 seconds
  const bps = xdr.ScVal.scvU32;
  const r = await send(d.gain_share, "create", [addr(ME), struct({
    instrument: sym("TGOLDSIM"), qty: i128(qty), loss_bps: bps(200), cover_bps: bps(10_000), keep_bps: bps(200), share_bps: bps(5_000), expiry: u64(expiry), valid_until: u64(expiry - 60),
  })]);
  listed = { id: String(r.value), until: expiry - 60 };
  log(`shared gain #${r.value}: listed ${usd(qty)} TGOLDSIM (FIXTURE price) -> ${explorer(r.hash)}`);
  return { id: listed.id };
}

/** Demo gold listings that nobody took in time. */
const TAKE_AFTER = 75, WATCH_MS = 10_000;
const passed = new Set<number>(); // finished, taken, ours or refused: not looked at again
let watched = 1; // every deal below this id has been passed
async function coverRound() {
  const count = Number((await call(d.gain_share, "count", [])).value);
  const now = Math.floor(Date.now() / 1000);
  for (let from = watched; from <= count; from += 20)
    for (const x of (await call(d.gain_share, "deals", [u64(from), xdr.ScVal.scvU32(20)])).value as Deal[]) {
      const id = Number(x.id);
      if (passed.has(id)) continue;
      if (x.status[0] !== "Open" || x.owner === ME || x.terms.instrument !== "TGOLDSIM" || Number(x.terms.valid_until) <= now) passed.add(id);
      else if (Number(x.created_at) + TAKE_AFTER <= now) {
        passed.add(id);
        await shared(`protect ${id}`, () => takeListing(x.id)).catch((e) => log(`shared gain #${id}: not taken, ${(e as Error).message.slice(0, 160)}`));
      }
    }
  while (passed.has(watched)) passed.delete(watched++);
}
if (!once && !dry && d.gain_share)
  void (async () => {
    for (;;) {
      await coverRound().catch((e) => log(`demo listings: ${(e as Error).message.slice(0, 160)}; retrying`));
      await new Promise((r) => setTimeout(r, WATCH_MS));
    }
  })();

/** Takes back the bot's own listings that nobody accepted in time. */
let seen = 1; // every deal below this id is finished or not ours
async function takeBackListings() {
  if (!d.gain_share || dry) return;
  const now = Math.floor(Date.now() / 1000);
  const count = Number((await call(d.gain_share, "count", [])).value);
  let first = count + 1;
  for (let from = seen; from <= count; from += 20) {
    for (const x of (await call(d.gain_share, "deals", [u64(from), xdr.ScVal.scvU32(20)])).value as Deal[]) {
      if (x.owner !== ME || x.status[0] !== "Open") continue;
      if (Number(x.terms.valid_until) + 60 > now) { first = Math.min(first, Number(x.id)); continue; }
      const r = await send(d.gain_share, "cancel", [addr(ME), u64(x.id)]);
      log(`shared gain #${x.id}: nobody accepted it, ${usd(BigInt(r.value as bigint))} ${x.terms.instrument} taken back -> ${explorer(r.hash)}`);
    }
  }
  seen = first;
}

if (!once && !dry) {
  const port = Number(process.env.QUOTE_PORT ?? 3199);
  createServer(async (req, res) => {
    const reply = (code: number, body: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET") {
        const t = await terms(url.searchParams.get("product") ?? "", Number(url.searchParams.get("expiry")));
        return reply(200, { spot: String(t.spot), levels: t.strikes.map((s) => ({ strike: String(s), premium: String(t.premium(s)) })) });
      }
      // the JSON type forces a CORS preflight, which is never answered: other websites cannot post here
      if (req.method !== "POST" || !req.headers["content-type"]?.startsWith("application/json")) return reply(405, { error: "not allowed" });
      let body = "";
      for await (const c of req) if ((body += c).length > 2000) return reply(413, { error: "too large" });
      const q = JSON.parse(body);
      if (q.protect) return reply(200, await shared(`protect ${q.protect}`, () => takeListing(BigInt(q.protect))));
      if (q.list) return reply(200, await shared("list", listDemoGold));
      reply(200, await openRequested(q));
    } catch (e) {
      const m = (e as Error).message;
      reply(400, { error: /Error\(/.test(m) ? "No live market price right now." : m.slice(0, 200) });
    }
  })
    .on("error", (e) => log(`quotes on request are off: ${e.message}`))
    .listen(port, "127.0.0.1", () => log(`quoting any date on 127.0.0.1:${port}`));
}

log(`writer ${ME}${dry ? " (dry run)" : ""}; margin ${MARGIN_BPS} bps`);
for (;;) {
  await round().catch((e) => log(`round failed: ${(e as Error).message}; retrying`));
  await takeBackListings().catch((e) => log(`shared gains: ${(e as Error).message}; retrying`));
  if (once) break;
  await new Promise((r) => setTimeout(r, POLL_MS));
}
