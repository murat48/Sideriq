"use client";
import { useState } from "react";
import Link from "next/link";
import { Addr, Advanced, Button, Card, Empty, Field, Input, TxStatus, useAsync, useTx } from "./ui";
import { AmountHelp, least, useDollarRoom } from "./AmountHelp";
import { Choice, Outcome } from "./Choices";
import { PayoffChart } from "./PayoffChart";
import { TopUp } from "./TopUp";
import { useAct } from "@/lib/act";
import { D } from "@/lib/config";
import { DEFAULT_WITHDRAW_LIMITS, evmSpendLimit } from "@/lib/evmAccount";
import { S7, f7, fpx, maxPayoutPerUnit, rel, safeP7 } from "@/lib/format";
import { fullGainAt, resultAt, type Deal } from "@/lib/gains";
import { usePrepareGain } from "@/lib/prepare";
import type { Product } from "@/lib/products";
import { quoteFill, type Offer } from "@/lib/protocol";
import { askDemoFloor } from "@/lib/quotes";
import { addr, i128, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

export const until = (t: bigint, short: boolean) =>
  new Date(Number(t) * 1000).toLocaleString("en-US", short ? { hour: "2-digit", minute: "2-digit", hour12: false } : { month: "short", day: "numeric", year: "numeric" });

type Item = { key: string; seller: string; high: bigint; low: bigint; qty: bigint; expiry: bigint; o?: Offer; d?: Deal };

/** Everything on sale for one asset, whichever way the seller wants to be paid, and one button to take it. */
export function ProtectMine({ product: P, offers, deals, error, spot, usd, owned, refresh, onDone }: {
  product: Product; offers: Offer[] | null; deals: Deal[] | null; error: string | null; spot: bigint | null; usd: bigint | null; owned: bigint | null;
  refresh: () => Promise<unknown>; onDone: () => void;
}) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepareGain(P);
  const dollars = useDollarRoom(usd);
  const [sel, setSel] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [asking, setAsking] = useState<string | null>(null); // "…" while the demo bot opens offers, or why it did not
  const short = !!P.fixture;

  const now = Date.now() / 1000;
  const live = (x: { status: readonly string[] }, valid: bigint, id: string) => x.status[0] === "Open" && Number(valid) > now && id === P.id;
  const items: Item[] = [
    ...(offers ?? []).filter((o) => live(o, o.valid_until, o.instrument) && o.qty_filled < o.qty_total && (!o.designated_buyer || o.designated_buyer === w.actor))
      .map((o) => ({ key: `o${o.id}`, seller: o.writer, high: o.payoff[1], low: o.payoff[0] === "PutSpread" ? o.payoff[2] : 0n, qty: o.qty_total - o.qty_filled, expiry: o.expiry, o })),
    ...(deals ?? []).filter((d) => live(d, d.terms.valid_until, d.terms.instrument))
      .map((d) => ({ key: `d${d.id}`, seller: d.seller, high: d.terms.floor, low: d.terms.low, qty: d.terms.qty, expiry: d.terms.expiry, d })),
  ].sort((a, b) => Number(a.seller === D.demo_writer) - Number(b.seller === D.demo_writer) || Number(a.expiry - b.expiry));
  const it = items.find((x) => x.key === sel) ?? items[0] ?? null;
  const shown = all ? items : items.slice(0, Math.max(4, items.indexOf(it) + 1));

  // a floor for a fee can be bought in part; a shared gain is taken whole
  const { o, d } = it ?? {};
  const typedQty = text ?? (it ? f7(least(it.qty, S7 / 10n, ...(owned ? [owned] : [])), 4).replace(/,/g, "") : "");
  const q = d ? d.terms.qty : safeP7(typedQty);
  const quote = useAsync(async () => (o && q && q > 0n ? { id: o.id, q, r: await quoteFill(o.id, q).catch((e: Error) => e.message) } : null), [o?.id, typedQty]);
  const cost = quote.data && quote.data.id === o?.id && quote.data.q === q ? quote.data.r : null;
  const fee = Array.isArray(cost) ? cost : null;
  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? { lim: await evmSpendLimit(w.actor, P.token) } : null), [w.actAs, w.actor, P.token, owned], 30_000);
  const base = DEFAULT_WITHDRAW_LIMITS[P.id];
  const lim = !cap.data ? null : cap.data.lim ? least(cap.data.lim.perTx, cap.data.lim.perDay - cap.data.lim.spentToday) : base ? least(base.perTx, base.perDay) : null;
  const poor = !!fee && usd !== null && usd < fee[0];
  const missing = !!d && owned !== null && owned < d.terms.qty;
  const problem = !it || !w.actor ? null
    : it.seller === w.actor ? "This is your own offer. Another account can take it here."
      : o && q && q > it.qty ? `This offer has ${f7(it.qty, P.qtyDp)} ${P.unit} left.`
        : missing ? `You need ${f7(it.qty, P.qtyDp)} ${P.unit} of ${P.noun} for this offer. You have ${f7(owned, P.qtyDp)}.`
          : d && lim !== null && lim < it.qty ? `Your account can move at most ${f7(lim, P.qtyDp)} ${P.unit} of ${P.noun} now.` : null;

  async function ask() {
    setAsking("…");
    const got = await Promise.allSettled([askDemoFloor(), ...(D.gain_share ? [askDemoFloor(true)] : [])]);
    await refresh();
    const bad = got.find((r) => r.status === "rejected");
    setAsking(bad && got.every((r) => r.status === "rejected") ? (bad.reason as Error).message : null);
  }
  async function take() {
    if (!it || !q || !w.actor || problem) return;
    const who = w.actor;
    const r = await tx.run(async (st) => {
      if (o) return act(D.options_market, "fill_offer", [addr(who), addr(who), u64(o.id), i128(q), i128(fee![0] + fee![1])], st);
      await prepare(who, true, st);
      return act(D.gain_share, "accept", [addr(who), u64(d!.id)], st);
    });
    if (r) {
      setDone(true);
      setSel(null);
      setText(null);
      onDone();
    }
  }

  const top = d && fullGainAt(d.terms);
  // a price that already moved up since the offer was made counts as a rise too
  const from = d ? (spot && spot > d.terms.gain_from ? spot : d.terms.gain_from) : 0n;
  const up = (from * 11n) / 10n;
  const already = d && spot ? resultAt(d.terms, spot).toSeller : 0n;
  const low = it ? it.low || (it.high * 9n) / 10n : 0n;
  const others = items.some((x) => x.seller !== w.actor);

  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
      <Card title="Choose an offer">
        {items.length === 0 && !P.fixture && <Empty>{offers && deals ? `Nobody covers ${P.noun} right now.` : error ? "The offers could not be loaded." : "Loading offers…"}</Empty>}
        {items.length > 0 && (
          <div role="radiogroup" aria-label="Offers" className="space-y-2">
            {shown.map((x) => (
              <Choice
                key={x.key}
                selected={it?.key === x.key}
                onSelect={() => { setSel(x.key); setText(null); setDone(false); }}
                title={x.low > 0n ? `From $${fpx(x.high)} down to $${fpx(x.low)}` : `Everything below $${fpx(x.high)}`}
                sub={<>Until {until(x.expiry, short)} ({rel(x.expiry)}) · {x.seller === w.actor ? "your offer" : x.seller === D.demo_writer ? "demo bot" : <>by <Addr a={x.seller} n={4} /></>}</>}
                side={x.o ? <><strong className="block">${fpx(x.o.premium_per_unit)}</strong>per {P.unit}, now</> : <><strong className="block">No fee</strong>{x.d!.terms.share_bps / 100}% of a rise</>}
              />
            ))}
            {shown.length < items.length && <Button kind="ghost" onClick={() => setAll(true)}>Show all {items.length}</Button>}
          </div>
        )}
        {P.fixture && offers && deals && !others && (
          <div className={items.length ? "mt-4" : ""}>
            <p className="mb-3 text-sm text-fg">Nobody else is selling right now. Try it with our demo bot: it covers you for 7 minutes.</p>
            <Button onClick={ask} disabled={asking === "…"}>{asking === "…" ? "Opening offers…" : "Get offers from the demo bot"}</Button>
            <p className="mt-2 text-sm text-mute">The price is simulated. Start at 20:00, 20:10, 20:20… to see a fall.</p>
            {asking && asking !== "…" && <p className="mt-2 text-sm text-bad">{asking}</p>}
          </div>
        )}
      </Card>

      {it && (
        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">{d ? `Cover ${f7(d.terms.qty, P.qtyDp)} ${P.unit} without a fee` : "Cover for a fee"}</h2>
          {o && (
            <div className="mt-4 rounded-lg bg-panel p-4 text-fg">
              <Field label={`How much ${P.noun}? (${P.unit})`}><Input inputMode="decimal" value={typedQty} onChange={(e) => setText(e.target.value)} /></Field>
              <AmountHelp room={owned === null || dollars.room === null ? null : least(it.qty, owned > 0n ? owned : it.qty, (dollars.room * S7) / o.premium_per_unit)} dp={P.qtyDp} value={typedQty} onPick={setText} shares={false}>
                You have {f7(owned, P.qtyDp)} {P.unit}. {f7(it.qty, P.qtyDp)} {P.unit} on offer.
              </AmountHelp>
              {owned !== null && !!q && q > owned && <p className="mt-2 text-sm text-mute">More than you own: the extra part is a bet on a fall.</p>}
            </div>
          )}
          <ul className="mt-2 divide-y divide-paper/15">
            <Outcome when="You pay now" what={d ? "$0" : fee ? `$${f7(fee[0])}` : "—"} note={d ? `your ${P.noun} is locked until ${until(it.expiry, short)}` : "once; it does not come back"} bad={!d} />
            <Outcome when={`${P.name} falls to $${fpx(low)}`} what={q ? `+$${f7(d ? resultAt(d.terms, low).toOwner : (q * (it.high - low)) / S7)}` : "—"} note={it.low > 0n ? "paid to you; the most you can get" : "paid to you; more if it falls further"} />
            {d
              ? <Outcome when={`It rises 10%, to $${fpx(up)}`} what={`−$${f7(resultAt(d.terms, up).toSeller)}`} note={`the seller's part of your gain; never more than $${f7(d.terms.max_gain)}`} bad />
              : <Outcome when="It rises" what="All yours" note="you only paid the fee" />}
          </ul>
          <div className="mt-4">
            <Button onClick={w.canAct ? take : w.connect} disabled={w.canAct ? !w.actor || !!problem || !q || poor || tx.busy || (!!o && !fee) : w.connecting}>
              {!w.canAct ? "Connect wallet" : d ? `Lock ${f7(d.terms.qty, P.qtyDp)} ${P.unit} and accept` : "Buy this floor"}
            </Button>
          </div>
          {already > 0n && <p className="mt-3 text-sm font-medium">{P.name} is already at ${fpx(spot)}, above the ${fpx(d!.terms.gain_from)} of this offer. At this price you would owe the seller ${f7(already)}.</p>}
          {problem && <p className="mt-3 text-sm">{problem}{missing && it.seller !== w.actor && <> <Link href="/protected" className="font-semibold underline">Buy {P.noun}</Link></>}</p>}
          {typeof cost === "string" && <p className="mt-3 text-sm">{cost}</p>}
          <p className="mt-4 text-sm text-slab-mute">
            Only the price {short ? "at that moment" : "on that day"} counts.{it.low > 0n && ` Below $${fpx(it.low)} the loss is yours.`} The seller&apos;s money is already locked in the contract.
          </p>
        </section>
      )}
      <div className="space-y-3 lg:col-span-2">
        <TopUp actor={w.actor} short={poor} onSent={onDone} />
        {done && <p className="text-base text-fg">Done. The result arrives by itself a few minutes after the date, in <Link href="/portfolio" className="font-medium text-accent hover:underline">My gold</Link>.</p>}
        <TxStatus s={tx} />
        {it && (
          <Advanced title="More about this offer">
            <p className="text-sm text-mute">
              {o ? "Offer" : "Shared gain"} #{String(o?.id ?? d!.id)} by <Addr a={it.seller} />. Settlement price: {(o ?? d!).oracle.feeds.map((f) => f.label).join(", ")}. {o ? "If there is no valid price, the fee comes back." : `If there is no valid price, both sides get back what they locked. The seller shares a rise above $${fpx(d!.terms.gain_from)}${top ? ` and earns no more once ${P.noun} is above $${fpx(top)}` : ""}; the part is paid in ${P.id}.`}
            </p>
            {o && q && fee && <PayoffChart product={P} payoff={o.payoff} qty={q} premium={fee[0]} spot={spot ?? undefined} when={until(o.expiry, short)} />}
            {o && <p className="text-sm text-mute">Highest payout: ${fpx(maxPayoutPerUnit(o.payoff))} per {P.unit}.</p>}
          </Advanced>
        )}
      </div>
    </div>
  );
}
