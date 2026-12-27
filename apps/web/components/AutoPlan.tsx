"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { FEE_BPS, ORDER_DAYS, PLAN_MAX_DEV_BPS, planFloor, planOffers, planSpend, planSplit, planTerms } from "@sideriq/sdk";
import { Chip, Line, Outcome, Question, Step } from "./Choices";
import { ConnectAccount } from "./ConnectAccount";
import { PlanCard, STOPPED } from "./PlanCard";
import { PlanChart } from "./PlanChart";
import { Advanced, Button, Card, Field, Input, Select, TxLink, TxStatus, useAsync, useTx } from "./ui";
import { useAct } from "@/lib/act";
import { D, VENUES } from "@/lib/config";
import { f7, fpx, safeP7 } from "@/lib/format";
import { evmSpendLimit, policyAllows, policyWithRecipient } from "@/lib/evmAccount";
import { LEVEL_NAMES, premiumOf, worthText } from "@/lib/guarantee";
import { AmountHelp, least } from "@/components/AmountHelp";
import { MarketClosed } from "@/components/MarketClosed";
import { TopUp } from "@/components/TopUp";
import { accountStatus, addTrustlines, missingTrust } from "@/lib/onboard";
import { hasMarket } from "@/lib/marketPrice";
import { SIM_WINDOW, priceHistory, priceNow } from "@/lib/price";
import { Ingot, ProductPicker, REAL_PRODUCTS, productById, useProduct } from "@/lib/products";
import { allOffers, ammQuote, plansOf } from "@/lib/protocol";
import { addr, balance, bool, i128, none, struct, sym, u32, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

const S7 = 10_000_000n;
const DAY = 86_400;
const usd = (v: bigint, dp = 2) => `${f7(v, dp)} TESTUSD`;

/** What the user picked on the home page; the form opens with that answer filled in and everything can still be changed. */
export type Goal = "daily" | "floor" | "bond" | "demo";

/**
 * Buy, protect, rotate: "$50 of gold every day, with a price floor if I want one; if it rises 5%, sell it and buy the bond token."
 *
 * One signature creates the plan and deposits the money for all its days in the auto-buy
 * contract. A price floor is optional and off by default: it is a put bought from whoever
 * sells one, never from SIDERIQ. "At least" is then the worst case the contract accepts
 * (`planFloor`), not today's better quote.
 */
export function AutoPlan({ goal }: { goal?: Goal }) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const { product: P, setProduct } = useProduct();
  useEffect(() => {
    if (goal) setProduct(goal === "demo" ? "TGOLDSIM" : "TGOLD");
  }, [goal, setProduct]);
  const [daily, setDaily] = useState("50");
  const [wantGuard, setGuard] = useState(goal === "floor");
  const guard = wantGuard && !P.fixture; // buy a put with every purchase; nobody sells one on a simulated price
  const [level, setLevel] = useState(0);
  const [sells, setSells] = useState(true);
  const [pct, setPct] = useState("5"); // the target, in %
  const pctNum = /^\d{1,3}([.,]\d{1,2})?$/.test(pct.trim()) ? Math.round(Number(pct.trim().replace(",", ".")) * 100) : 0;
  const riseOk = !sells || (pctNum >= 10 && pctNum <= 10_000);
  const rise = sells && riseOk ? pctNum : 0; // bps, 0 keeps the asset
  const [thenId, setThen] = useState(goal === "bond" || goal === "demo" ? "TBOND" : ""); // "" keeps the dollars
  const T = rise && D.auto_switch && thenId !== P.id ? productById(thenId) : undefined;
  const [days, setDays] = useState(goal === "demo" ? "1" : "7");
  const [every, setEvery] = useState(DAY);
  const [max, setMax] = useState("");
  const [made, setMade] = useState<{ hash: string; what: "once" | "plan" | "stopped" } | null>(null);

  const bal = useAsync(async () => (w.actor ? balance(D.testusd, w.actor) : null), [w.actor], 20_000);
  const plans = useAsync(async () => (w.actor ? plansOf(w.actor) : []), [w.actor], 15_000);
  const ref = useAsync(() => priceNow(P.id), [P.id], P.fixture ? 10_000 : 30_000);
  const now = ref.data?.id === P.id ? ref.data : null;
  const spot = now?.chain ?? null; // the contracts' price decides when the plan buys
  const past = useAsync(() => priceHistory(P.id).then((points) => ({ id: P.id, points })), [P.id], P.fixture ? 30_000 : 60_000); // successful reads are kept for 5 minutes; a failed one is tried again
  const line = past.data?.id === P.id ? [...past.data.points, ...(now && (now.from === "market" || !hasMarket(P.id)) && now.from !== "pools" ? [{ t: now.t, price: Number(now.price) }] : [])] : [];
  // every purchase of this product in the last 10 days, whichever plan made it
  const dots = (plans.data ?? []).filter((p) => p.instrument === P.id).flatMap((p) => p.buys)
    .filter((b) => Number(b.at) > Date.now() / 1000 - (P.fixture ? SIM_WINDOW : 10 * DAY)).sort((a, b) => Number(a.at - b.at))
    .map((b) => ({ t: Number(b.at), price: Number(((b.spent - b.premium - b.fee) * S7) / b.received) }));
  // the simulated price is a wave: bought near its top, the target is never reached
  const top = P.fixture ? Math.max(0, ...line.map((x) => x.price)) : 0;
  const tooHigh = P.fixture && rise > 0 && !!now && top > 0 && Number(now.price) * (10_000 + rise + 50) > top * 10_000;
  const [form, setForm] = useState(!!goal);
  const offers = useAsync(allOffers, [], 60_000);

  const amt = safeP7(daily);
  const runs = /^\d+$/.test(days.trim()) ? Number(days) : 0;
  const maxPrice = max.trim() ? safeP7(max) : 0n;
  const maxBad = maxPrice === null || maxPrice < 0n;
  const amtOk = !!amt && amt >= S7 && amt <= 1_000n * S7;
  const daysOk = runs >= 1 && runs <= 90;
  const ok = amtOk && daysOk && riseOk && !maxBad;
  const terms = (l: number | null) => planTerms({ instrument: P.id, level: l, daily: amt!, runs, interval: every, takeProfitBps: rise, thenBuy: T?.id, maxPrice: maxPrice || 0n });
  const total = ok ? amt * BigInt(runs) : null;
  const chosen = guard ? level : null;
  const floor = ok && guard ? planFloor(terms(level)) : null;

  // what the first buy would look like right now, on the pool that gives the most
  const quote = useAsync(async () => {
    if (!amtOk) return null;
    const venues = VENUES.filter((v) => P.id === "TGOLD" || v.key !== "test_amm");
    const outs = await Promise.all(venues.map((v) => ammQuote(D.testusd, P.token, amt!, v.adapter).catch(() => 0n)));
    return { key: `${P.id}:${amt}`, out: outs.reduce((a, b) => (b > a ? b : a), 0n) };
  }, [P.id, daily], 30_000);
  const out = quote.data?.key === `${P.id}:${amt}` ? quote.data.out : 0n;
  const today = (() => {
    if (!ok || !spot || out <= 0n) return null;
    if (!guard) {
      const into = planSpend(amt!);
      return { qty: (out * into) / amt!, premium: 0n, price: (amt! * S7) / out, into };
    }
    const t = terms(level);
    const o = planOffers((offers.data ?? []) as never[], P.id, t, spot, out, Math.floor(Date.now() / 1000))[0] as { premium_per_unit: bigint } | undefined;
    const into = o ? planSplit(t, out, o.premium_per_unit) : null;
    if (!o || into === null) return null;
    const qty = (out * into) / amt!;
    return { qty, premium: premiumOf(o, qty), price: (amt! * S7) / out, into };
  })();
  const wait = !ok || quote.loading || (guard && offers.loading) || ref.loading ? null
    : !spot ? `There is no live ${P.noun} price right now (markets close on weekends and holidays). The plan starts when prices are back.`
      : today && today.price * 10_000n > spot * BigInt(10_000 + PLAN_MAX_DEV_BPS) ? "The pools are more expensive than the market right now. The plan buys once they are within 1%."
        : today && maxPrice && today.price > maxPrice ? `${P.name} is above your limit now. The plan buys once it is below $${fpx(maxPrice)}.`
          : guard && !today && out > 0n ? "Nobody sells a price floor that fits right now. The plan buys as soon as there is one; choose No to buy without it." : null;
  // the sale at the target; moving on costs two pool fees of about 0.3% and SIDERIQ's 0.2%
  const atTarget = ok && rise ? ((today?.into ?? (guard ? (amt * 985n) / 1_000n : planSpend(amt))) * BigInt(10_000 + rise)) / 10_000n : null;
  const sold = atTarget && T ? (atTarget * 9_920n) / 10_000n : atTarget;
  // a small target may not even cover the fees and the price floor
  const cost = today ? today.into + today.premium + (today.into * BigInt(FEE_BPS)) / 10_000n : amt;
  const lossAtTarget = sold !== null && cost !== null && sold <= cost;

  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? evmSpendLimit(w.actor, D.testusd) : null), [w.actAs, w.actor, made], 30_000);
  const capMsg = cap.data && total !== null
    ? total > cap.data.perTx
      ? `Your account can send at most ${usd(cap.data.perTx, 0)} at once. Choose fewer days or a smaller amount.`
      : cap.data.spentToday + total > cap.data.perDay ? `Your account's daily limit is ${usd(cap.data.perDay, 0)}, and ${usd(cap.data.spentToday)} is already used today.` : null
    : null;
  const short = total !== null && bal.data != null && bal.data < total;
  // the most per purchase: what the account holds (and may send at once), spread over the purchases
  const n = daysOk ? BigInt(runs) : 1n;
  const accountCap = cap.data ? least(cap.data.perTx, cap.data.perDay - cap.data.spentToday) : null;
  const perBuy = bal.data == null ? null : least(1_000n * S7, least(bal.data, accountCap ?? bal.data) / n);
  const each = every === DAY ? "every day" : "every 5 minutes";

  async function start() {
    if (!ok || !w.actor || total === null) return;
    const who = w.actor;
    const t = terms(chosen);
    setMade(null);
    const r = await tx.run(async (st) => {
      // accounts made before plans existed do not list this contract in their policy yet
      const orders = T ? { contract: D.auto_switch, calls: ["create", "cancel"] } : undefined; // to be able to cancel the order a purchase places
      if (w.actAs !== "wallet" && !((await policyAllows(who, D.auto_buy, ["create", "stop"])) && (!orders || (await policyAllows(who, orders.contract, orders.calls)))))
        await act(who, "set_policy", [await policyWithRecipient(who, D.auto_buy, undefined, ["create", "stop"], orders)], (m) => st("Allow plans on your account: " + m));
      // a wallet must hold both assets' trustlines, or a purchase could not be delivered
      if (w.actAs === "wallet" && w.address) {
        const need = missingTrust(await accountStatus(w.address), true).filter((a) => a.getCode() === P.id || a.getCode() === T?.id);
        if (need.length) await addTrustlines(w.address, w.sign, need, (m) => st(`Allow ${need.map((a) => a.getCode()).join(" and ")} on your account: ` + m));
      }
      return act(D.auto_buy, "create", [addr(who), sym(P.id), struct({
        daily: i128(t.daily), runs: u32(t.runs), interval: u64(t.interval), with_put: bool(t.with_put), min_strike_bps: u32(t.min_strike_bps), max_premium_bps: u32(t.max_premium_bps),
        term_min: u64(t.term_min), term_max: u64(t.term_max), max_dev_bps: u32(t.max_dev_bps), max_price: i128(t.max_price), take_profit_bps: u32(t.take_profit_bps),
        then_buy: t.then_buy ? sym(t.then_buy) : none(),
      })], st);
    });
    if (!r) return;
    setMade({ hash: r.hash, what: runs === 1 ? "once" : "plan" });
    setForm(false);
    bal.refresh();
    plans.refresh();
  }
  // a one-day plan is finished a minute or two after it starts, so the newest purchase stays on the page; the rest is in My gold
  const latest = plans.data?.find((p) => p.status[0] === "Done" && Number(p.created_at) > Date.now() / 1000 - DAY);
  const shown = plans.data?.filter((p) => p.status[0] === "Active" || p === latest) ?? [];
  const more = (plans.data ?? []).filter((p) => p.buys.length > 0 && !shown.includes(p)).length;
  const showForm = form || (shown.length === 0 && (!w.actor || !!plans.data || !!plans.error));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div aria-live="polite">
          <p className="flex items-center text-sm text-mute"><Ingot color={P.tint} />{P.name} price now, per {P.unit}</p>
          <p className="display mt-1 text-4xl tabular-nums text-fg">{now ? `$${f7(now.price, P.priceDp)}` : ref.loading ? "…" : "\u2014"}</p>
          <p className="mt-1 text-sm text-mute">{!now ? (ref.loading ? "Loading…" : "No price right now")
            : P.fixture ? "FIXTURE: a simulated price for demonstrations, not the price of gold"
            : now.from === "market" ? now.still || Date.now() / 1000 - now.t > 1800 ? `Last market price, from Reflector. The market looks closed (weekend or holiday), so it is not moving.` : "Real market price from Reflector"
              : now.from === "oracle" ? `Live, ${P.source}` : "The market is closed. This is the price in the pools."}</p>
        </div>
        <ProductPicker fixtures />
      </div>
      <MarketClosed />
      <section className="rounded-xl bg-panel p-5" aria-label="Price and purchases"><PlanChart key={P.id} product={P} prices={line} buys={dots} loading={past.loading || past.data?.id !== P.id && !past.error} /></section>
      {made && (
        <div className="rounded-md border border-ok/30 bg-ok/5 p-4">
          <p className="text-base text-fg">{made.what === "once" ? "Done. The purchase is usually made within one or two minutes and stays below." : made.what === "stopped" ? STOPPED : "Your plan is running. You do not need to keep this page open."}</p>
          <p className="mt-2 text-sm text-mute"><TxLink hash={made.hash} /></p>
        </div>
      )}
      {!showForm && shown.length === 0 && <p className="text-sm text-mute">Loading your plans…</p>}
      {shown.length > 0 && <Button kind="ghost" onClick={() => setForm(!form)}>{form ? "Close" : "Buy more"}</Button>}
      {showForm && <div className="grid gap-4 lg:grid-cols-[1fr_1.05fr] lg:items-start">
      <Card>
        <div className="space-y-8">
          <Step n={1} title="Buy">
          <Question label="How much every day?">
            <div className="relative">
              <Input aria-label="How much every day" value={daily} onChange={(e) => setDaily(e.target.value)} inputMode="decimal" className="pr-24 !text-2xl font-semibold" />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">TESTUSD</span>
            </div>
            <div className="mt-2 flex gap-2">
              {["20", "50", "100"].map((v) => <Chip key={v} onClick={() => setDaily(v)} active={daily === v}>{v}</Chip>)}
            </div>
            <AmountHelp room={perBuy} dp={0} value={daily} onPick={setDaily} shares={false}>
              You have {f7(bal.data)} TESTUSD{accountCap !== null && accountCap < (bal.data ?? 0n) && <>, and this account can send ${f7(accountCap, 0)} of it now</>}. That is at most ${f7(perBuy, 0)} {n > 1n ? <>{each}, {String(n)} times</> : "at once"}.
            </AmountHelp>
            {amtOk && out > 0n && <p className="mt-2 text-sm text-mute">${f7(amt, 0)} buys about {f7(out, P.qtyDp)} {P.unit} of {P.noun} now.</p>}
            {!amtOk && <p className="mt-2 text-sm text-warn">Choose between 1 and 1,000 a day.</p>}
          </Question>

          <Question label={every === DAY ? "For how many days?" : "How many times?"} note="stop at any time">
            <Input aria-label="For how many days" value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" className="!text-xl font-semibold" />
            <div className="mt-2 flex gap-2">
              {["1", "7", "14", "30"].map((v) => <Chip key={v} onClick={() => setDays(v)} active={days === v}>{v}</Chip>)}
            </div>
            {!daysOk && <p className="mt-2 text-sm text-warn">Choose from 1 to 90.</p>}
          </Question>

          </Step>

          <Step n={2} title="Protect" optional>
            {P.fixture ? <p className="text-sm text-mute">A plan&apos;s floor runs for about a week, so there is none for {P.noun}. To see one end in minutes, open <Link href="/options" className="font-medium text-accent hover:underline">Price floors</Link>.</p> : (
              <Question label="Add a price floor?">
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Add a price floor">
                  <Chip onClick={() => setGuard(false)} active={!guard}>No</Chip>
                  <Chip onClick={() => setGuard(true)} active={guard}>Yes, buy one from a seller</Chip>
                </div>
                {guard && (
                  <div className="mt-3">
                    <Select aria-label="Price floor" value={String(level)} onChange={(e) => setLevel(Number(e.target.value))}>
                      {LEVEL_NAMES.map((name, i) => <option key={name} value={i}>{ok ? `At least $${worthText(planFloor(terms(i)))} of every $${f7(amt, 0)}` : name}</option>)}
                    </Select>
                  </div>
                )}
                <p className="mt-2 text-sm text-mute">
                  {guard ? <>A seller locks the full amount first; SIDERIQ does not guarantee it. On this testnet the seller is our demo bot. It counts once, about a week after each purchase{today && <>, and costs about ${f7(today.premium)} of the ${f7(amt!, 0)} today</>}. A lower floor costs less.</>
                    : `If the price falls, your ${P.noun} is worth less and the loss is yours.`}
                </p>
              </Question>
            )}
          </Step>

          <Step n={3} title="Rotate" optional>
          <Question label="Sell when it rises?">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Sell when it rises">
              <Chip onClick={() => setSells(false)} active={!sells}>Keep it</Chip>
              {["1", "3", "5", "10"].map((v) => <Chip key={v} onClick={() => (setSells(true), setPct(v))} active={sells && pct.trim() === v}>+{v}%</Chip>)}
            </div>
            <div className="relative mt-2 w-40">
              <Input aria-label="Your own percentage" value={sells ? pct : ""} placeholder="your own" onChange={(e) => (setSells(true), setPct(e.target.value))} inputMode="decimal" className="pr-8" />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">%</span>
            </div>
            {!riseOk && <p className="mt-2 text-sm text-warn">Enter a percentage from 0.1 to 100, or choose Keep it.</p>}
            <p className="mt-2 text-sm text-mute">
              {!riseOk ? "" : rise ? `Each day's ${P.noun} is sold once it is up ${rise / 100}%. You do not get what it gains after that.` : `The ${P.noun} stays in your account.`}
            </p>
            {lossAtTarget && <p className="mt-2 text-sm text-warn">At +{rise / 100}% a sale brings about ${f7(sold!)}, but the purchase costs ${f7(cost!)} with {guard ? "its price floor and fees" : "the fees"}. You would lose a little; choose a higher target.</p>}
          </Question>

          {sells && D.auto_switch && (
            <Question label="Buy something else with that money?">
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Buy something else with that money">
                <Chip onClick={() => setThen("")} active={!T}>Keep dollars</Chip>
                {REAL_PRODUCTS.filter((x) => x.id !== P.id).toReversed().map((x) => <Chip key={x.id} onClick={() => setThen(x.id)} active={T?.id === x.id}>{x.name}</Chip>)}
              </div>
              {T && <p className="mt-2 text-sm text-mute">The sale and this purchase happen in one transaction: both or neither. {T.blurb}</p>}
            </Question>
          )}
          </Step>
        </div>

        <Advanced title="Details & settings">
          <Field label={`Do not buy above ($ per ${P.unit})`} hint="Optional. On days above this price the plan waits.">
            <Input value={max} onChange={(e) => setMax(e.target.value)} placeholder="not used" inputMode="decimal" />
          </Field>
          {maxBad && <p className="text-sm text-warn">Enter a price, or leave it empty.</p>}
          <Field label="How often" hint={every === DAY ? undefined : "For trying the plan on testnet. A real plan buys once a day."}>
            <Select value={String(every)} onChange={(e) => setEvery(Number(e.target.value))}>
              <option value={DAY}>Every day</option>
              <option value={300}>Every 5 minutes (test setting)</option>
            </Select>
          </Field>
          {ok && (
            <div className="text-sm">
              {today && <Line k="First purchase at prices now" v={`${f7(today.qty, P.qtyDp)} ${P.id}`} />}
              {guard && <Line k="The price floor may cost at most" v={`${usd((amt * BigInt(terms(level).max_premium_bps)) / 10_000n)} a day`} />}
              <Line k="Price paid at most" v="1% above the market price" />
              {guard && <Line k="Floor price at least" v={`${terms(level).min_strike_bps / 100}% of the market price`} />}
              {T && <Line k={`Sale and purchase of ${T.id}`} v="each at most 1.5% from the market price" />}
              {guard && <Line k="Each price floor ends" v="4 to 11 days after its purchase" />}
              {rise > 0 && <Line k="If the target is not reached" v={`the ${P.noun} comes back ${guard ? "when its price floor ends" : `after ${ORDER_DAYS} days`}`} />}
            </div>
          )}
          <p className="text-xs text-mute">
            The contract checks these limits on every purchase and skips the day if one is not met. Anyone can start a due purchase, and SIDERIQ&apos;s bot does. Nobody but you can
            stop the plan or take money out of it.{guard && <> A price floor is a cash-settled put, fully collateralized by its seller and checked once, on its date. It stays with you until then even after a sale. If no floor is on sale, the plan waits.</>}
          </p>
        </Advanced>
      </Card>

      <div className="min-w-0 space-y-4 lg:sticky lg:top-6">
        <section className="rounded-xl bg-slab p-5 text-paper sm:p-7" aria-label="What the plan does">
          {ok ? (
            <>
              <h2 className="display text-2xl sm:text-3xl">${f7(amt, 0)} of {P.noun} {runs === 1 ? "once" : each}</h2>
              <ul className="mt-5 divide-y divide-slab-line">
                {rise ? <Outcome when={`If it rises ${rise / 100}%`} what={<>about ${f7(sold ?? 0n, rise < 500 ? 2 : 0)}{T && <span className="text-base"> in {T.id}</span>}</>} note={T ? `sold, and ${T.noun} bought with it` : "sold for you"} />
                  : <Outcome when="If it rises" what="all yours" note="no upper limit" />}
                {floor !== null ? <Outcome when="If it falls" what={<>at least ${worthText(floor)}</>} note="a week later" /> : <Outcome when="If it falls" what="worth less" note="the loss is yours" bad />}
                {runs > 1 && <Outcome when="If you stop" what="money back" note="for the days left" />}
              </ul>
              {runs > 1 && <p className="mt-4 text-sm text-slab-mute">Amounts are for each day&apos;s ${f7(amt, 0)}.</p>}
            </>
          ) : <p className="text-base text-slab-mute">Choose an amount and a number of days.</p>}
        </section>
        <Card>
          <div className="space-y-5">
            {wait && <p className="text-sm text-warn">{wait}</p>}
            {!wait && tooHigh && <p className="text-sm text-warn">The simulated price is high in its 10-minute wave, so +{rise / 100}% may not be reached. Wait a few minutes until it is low, then buy.</p>}
            <TopUp actor={w.actor} short={short} onSent={bal.refresh} />
            {ok && <p className="text-sm tabular-nums text-mute">SIDERIQ&apos;s fee: ${f7(amt * BigInt(FEE_BPS) / 10_000n)} {runs === 1 ? "" : "per purchase "}({FEE_BPS / 100}%), already inside the ${f7(amt, 0)}.{T && <> When {P.noun} is sold and {T.noun} bought, 0.2% of that sale too.</>}</p>}
            {capMsg && <p className="text-sm text-warn">{capMsg}</p>}
            {w.canAct ? (
              <Button onClick={start} disabled={!w.actor || !ok || tx.busy || short || !!capMsg}>
                {tx.busy ? "Working…" : ok ? runs === 1 ? `Buy $${f7(amt, 0)} of ${P.noun}` : `Start: deposit $${f7(total, 0)}` : "Start"}
              </Button>
            ) : <ConnectAccount />}
            <TxStatus s={tx} />
          </div>
        </Card>
      </div>
    </div>}
      {shown.map((p) => <PlanCard key={`${p.contract}${p.id}`} plan={p} onChange={() => (plans.refresh(), bal.refresh())} onStopped={(hash) => setMade({ hash, what: "stopped" })} />)}
      {more > 0 && <p className="text-sm"><Link href="/portfolio" className="font-medium text-accent hover:underline">{more} earlier plan{more === 1 ? "" : "s"} in My gold</Link></p>}
    </div>
  );
}
