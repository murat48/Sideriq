"use client";
import { useState } from "react";
import Link from "next/link";
import { Advanced, Button, Card, Field, Input, TxStatus, useTx } from "./ui";
import { AmountHelp, least, useDollarRoom } from "./AmountHelp";
import { Chip, Choice, Outcome, Question } from "./Choices";
import { DatePicker } from "./DatePicker";
import { until } from "./ProtectMine";
import { TopUp } from "./TopUp";
import { useAct } from "@/lib/act";
import { D } from "@/lib/config";
import { S7, f7, fpx, safeP7 } from "@/lib/format";
import { MAX_SHARE_BPS, fullGainAt, resultAt, type Deal } from "@/lib/gains";
import { usePrepareGain } from "@/lib/prepare";
import type { Product } from "@/lib/products";
import type { Offer } from "@/lib/protocol";
import { MAX_COLLATERAL, useGuaranteeDate } from "@/lib/quotes";
import { addr, enumVal, i128, none, struct, sym, u32, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

const dec = (v: bigint) => fpx(v).replace(/,/g, "");
/** "12.5" percent as 125; null while it makes no sense. */
const tenths = (s: string) => (/^\d{1,2}([.,]\d)?$/.test(s.trim()) ? Math.round(Number(s.trim().replace(",", ".")) * 10) : null);

/** Three questions: the most to lose, what to get for it, and until when. The rest has a working default under "Change the details". */
export function CoverSomebody({ product: P, price, feeBps, offers, deals, usd, onDone }: {
  product: Product; price: bigint | null; feeBps: number; offers: Offer[] | null; deals: Deal[] | null; usd: bigint | null; onDone: () => void;
}) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepareGain(P);
  const date = useGuaranteeDate();
  const [mins, setMins] = useState(6);
  const [risk, setRisk] = useState("20");
  const [pay, setPay] = useState<"fee" | "share">("fee");
  const [feeText, setFee] = useState<string | null>(null); // null: 5% of what is locked
  const [share, setShare] = useState("20");
  const [times, setTimes] = useState<number | null>(2); // the most to earn as a multiple of what is locked; null: `cap`
  const [cap, setCap] = useState("");
  const [startText, setStart] = useState<string | null>(null); // null: follows the live price
  const start = startText ?? (price ? dec(price) : "");
  const [gap, setGap] = useState(P.fixture ? "0" : "5");
  const [cover, setCover] = useState("10"); // percent; "" covers the whole fall

  const g = safeP7(start), r = safeP7(risk);
  const drop = tenths(gap), cut = cover.trim() === "" ? 1_000 : tenths(cover);
  const k = !g || drop === null ? null : (g * BigInt(1_000 - drop)) / 1_000n;
  const low = !k || cut === null || cut < 10 ? null : cut === 1_000 ? 0n : (k * BigInt(1_000 - cut)) / 1_000n;
  const dollars = useDollarRoom(usd);
  const limit = dollars.limit === null ? MAX_COLLATERAL : least(MAX_COLLATERAL, dollars.limit);
  const room = usd === null ? null : least(usd, limit);
  // how much is covered follows from the risk; rounded up, unless that would take more than there is
  const gapUsd = k && low !== null ? k - low : 0n;
  const lockFor = (n: bigint) => (n * gapUsd + S7 - 1n) / S7;
  const qUp = r && gapUsd > 0n ? (r * S7 + gapUsd - 1n) / gapUsd : 0n;
  const q = qUp > 0n && lockFor(qUp) > (room ?? MAX_COLLATERAL) ? qUp - 1n : qUp;
  const locked = q > 0n ? lockFor(q) : null;
  // for a fee
  const fee = feeText === null ? (r ? r / 20n : null) : safeP7(feeText);
  const perUnit = fee && q > 0n ? (fee * S7 + q - 1n) / q : null;
  const earn = perUnit ? (((q * perUnit) / S7) * BigInt(10_000 - feeBps)) / 10_000n : null;
  // for a part of the rise
  const part = tenths(share);
  const bps = part !== null && part >= 10 && part * 10 <= MAX_SHARE_BPS ? part * 10 : null;
  const most = times === null ? safeP7(cap) : locked === null ? null : locked * BigInt(times);
  const t = g && k && q > 0n && low !== null && bps && most ? { qty: q, floor: k, low, gain_from: g, share_bps: bps, max_gain: most } : null;
  const up = g ? (g * 11n) / 10n : 0n;
  const top = t && fullGainAt(t);

  const tooMuch = !!locked && locked > limit;
  const poor = !!locked && usd !== null && usd < locked;
  const ready = !!locked && (P.fixture || !!date.expiry) && (pay === "fee" ? !!perUnit : !!t);

  async function publish() {
    if (!ready || !k || low === null || !w.actor) return;
    const who = w.actor;
    const res = await tx.run(async (st) => {
      if (pay === "share") await prepare(who, false, st);
      // the simulated price has a record every 30 seconds
      const expiry = P.fixture ? Math.ceil((Date.now() / 1000 + mins * 60) / 30) * 30 : date.expiry!;
      if (pay === "fee")
        return act(D.options_market, "create_offer", [addr(who), sym(P.id), low > 0n ? enumVal("PutSpread", i128(k), i128(low)) : enumVal("Put", i128(k)), i128(q), i128(perUnit!), u64(expiry), u64(expiry - 60), none()], st);
      return act(D.gain_share, "create", [addr(who), struct({
        instrument: sym(P.id), qty: i128(t!.qty), floor: i128(t!.floor), low: i128(t!.low), gain_from: i128(t!.gain_from), share_bps: u32(t!.share_bps), max_gain: i128(t!.max_gain),
        expiry: u64(expiry), valid_until: u64(expiry - 60),
      })], st);
    });
    if (res) onDone();
  }
  const takeBack = (contract: string, id: bigint) => tx.run((st) => act(contract, contract === D.gain_share ? "cancel" : "cancel_offer", [addr(w.actor!), u64(id)], st)).then(onDone);

  const mine = [
    ...(offers ?? []).filter((o) => o.writer === w.actor && o.status[0] === "Open" && o.instrument === P.id && o.qty_filled < o.qty_total)
      .map((o) => ({ contract: D.options_market, id: o.id, high: o.payoff[1], valid: o.valid_until, expiry: o.expiry, money: o.collateral_total - o.collateral_assigned, sold: o.qty_filled > 0n })),
    ...(deals ?? []).filter((d) => d.seller === w.actor && d.status[0] === "Open" && d.terms.instrument === P.id)
      .map((d) => ({ contract: D.gain_share, id: d.id, high: d.terms.floor, valid: d.terms.valid_until, expiry: d.terms.expiry, money: d.locked, sold: false })),
  ].sort((a, b) => Number(b.expiry - a.expiry));

  const own = (label: string, value: string, set: (v: string) => void, unit: "%" | "$") => (
    <span className="flex w-28 items-center gap-1.5">{unit === "$" && "$"}<Input inputMode="decimal" aria-label={label} placeholder="other" value={value} onChange={(e) => set(e.target.value)} />{unit === "%" && "%"}</span>
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="Your offer">
          <div className="space-y-6">
            <div>
              <Question label="1. How much can you lose at most?" note="locked until the end">
                <Input inputMode="decimal" aria-label="The most you can lose, in dollars" value={risk} onChange={(e) => setRisk(e.target.value)} className="!text-lg font-semibold" />
              </Question>
              <AmountHelp room={room} dp={2} value={risk} onPick={setRisk}>You have {f7(usd)} TESTUSD.</AmountHelp>
            </div>
            <Question label="2. What do you want for it?">
              {D.gain_share && (
                <div role="radiogroup" aria-label="What do you want for it?" className="mb-4 space-y-2">
                  <Choice selected={pay === "fee"} onSelect={() => setPay("fee")} title="A fee now" sub="Yours as soon as somebody buys, even if the price falls later."
                    side={<><strong className="block">{earn ? `$${f7(earn)}` : "—"}</strong>fixed</>} />
                  <Choice selected={pay === "share"} onSelect={() => setPay("share")} title="A part of the gain" sub="Only if the price rises. No rise, no earnings."
                    side={<><strong className="block">{t ? `$0 to $${f7(t.max_gain)}` : "—"}</strong>you set the limit</>} />
                </div>
              )}
              {pay === "fee" ? (
                <Field label="Your fee, in dollars" hint="Paid once, when somebody buys. A lower fee sells more easily.">
                  <Input inputMode="decimal" value={feeText ?? (r ? f7(r / 20n).replace(/,/g, "") : "")} onChange={(e) => setFee(e.target.value)} />
                </Field>
              ) : (
                <div className="space-y-4">
                  <div>
                    <p className="mb-2 text-sm font-medium text-fg">Your part of a rise</p>
                    <div className="flex flex-wrap items-center gap-2">{["10", "20", "50"].map((c) => <Chip key={c} onClick={() => setShare(c)} active={share === c}>{c}%</Chip>)}{own("Your own part of a rise", share, setShare, "%")}</div>
                    {bps === null && <p className="mt-2 text-sm text-bad">From 1% to 50%: the owner keeps at least half.</p>}
                  </div>
                  <div>
                    <p className="mb-2 text-sm font-medium text-fg">The most you can earn</p>
                    <div className="flex flex-wrap items-center gap-2">
                      {[1, 2, 3].map((n) => <Chip key={n} onClick={() => setTimes(n)} active={times === n}>{locked ? `$${f7(locked * BigInt(n))}` : `${n}×`}</Chip>)}
                      {own("Your own maximum in dollars", times === null ? cap : "", (v) => { setTimes(null); setCap(v); }, "$")}
                    </div>
                    <p className="mt-2 text-sm text-mute">Your limit. Above it, the rest of the gain stays with the owner.</p>
                  </div>
                  {t && g && (
                    <div aria-label="What you would earn" className="grid grid-cols-4 gap-2 rounded-lg bg-well p-3 text-center text-sm tabular-nums">
                      <span className="col-span-4 font-medium text-fg">If {P.noun} rises, you earn</span>
                      {[5n, 10n, 20n].map((n) => (
                        <span key={String(n)}><span className="block text-mute">+{String(n)}%</span><strong className="text-fg">${f7(resultAt(t, (g * (100n + n)) / 100n).toSeller)}</strong></span>
                      ))}
                      <span><span className="block text-mute">at most</span><strong className="text-fg">${f7(t.max_gain)}</strong></span>
                    </div>
                  )}
                </div>
              )}
            </Question>
            {P.fixture ? (
              <Question label="3. Until when?">
                <div className="flex flex-wrap gap-2">{[6, 8, 15].map((m) => <Chip key={m} onClick={() => setMins(m)} active={mins === m}>{m} minutes</Chip>)}</div>
              </Question>
            ) : <DatePicker d={date} any shown={null} label="3. Until when?" note="only the price on this day counts" shortest />}
          </div>
          <Advanced title="Change the details">
            <p className="text-sm text-fg">{k && low !== null ? <>You cover {f7(q, P.qtyDp)} {P.unit} {low > 0n ? `from $${fpx(k)} down to $${fpx(low)}` : `for everything below $${fpx(k)}`}. {P.name} is now ${fpx(price)}.</> : g ? "Enter percentages from 1 to 99." : "Waiting for a price. You can also type one."}</p>
            <Question label={`Starting price ($ per ${P.unit})`}><Input inputMode="decimal" aria-label="Starting price" value={start} onChange={(e) => setStart(e.target.value)} /></Question>
            <Question label="Your cover begins" note="the owner carries the fall before it">
              <div className="flex flex-wrap items-center gap-2">{["0", "5", "10"].map((c) => <Chip key={c} onClick={() => setGap(c)} active={gap === c}>{c === "0" ? "at that price" : `${c}% below`}</Chip>)}{own("Your own distance", gap, setGap, "%")}</div>
            </Question>
            <Question label="How much of a fall you cover">
              <div className="flex flex-wrap items-center gap-2">{["5", "10", "20"].map((c) => <Chip key={c} onClick={() => setCover(c)} active={cover === c}>first {c}%</Chip>)}<Chip onClick={() => setCover("")} active={cover === ""}>all of it</Chip>{own("Your own cover percentage", cover, setCover, "%")}</div>
            </Question>
            {pay === "share" && <p className="text-sm text-mute">Cover that begins at today&apos;s price is usually worth much more than a small part of a rise. Begin lower, or ask for a larger part.</p>}
          </Advanced>
        </Card>

        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">What can happen</h2>
          <ul className="mt-2 divide-y divide-paper/15">
            {pay === "fee"
              ? <Outcome when={`${P.name} ends above $${k ? fpx(k) : "—"}`} what={earn ? `+$${f7(earn)}` : "—"} note={`your fee, after our ${feeBps / 100}%`} />
              : (
                <>
                  <Outcome when={`${P.name} rises 10%, to $${g ? fpx(up) : "—"}`} what={t ? `+$${f7(resultAt(t, up).toSeller)}` : "—"} note={`your part, paid in ${P.id}`} />
                  <Outcome when={`It rises above $${top ? fpx(top) : "—"}`} what={t ? `+$${f7(t.max_gain)}` : "—"} note="the most you can earn" />
                </>
              )}
            <Outcome when={low === 0n ? "It falls to zero" : `It falls to $${low ? fpx(low) : "—"} or lower`} what={locked ? `−$${f7(locked)}` : "—"} note={pay === "fee" ? "the most you can lose; the fee stays yours" : "the most you can lose"} bad />
          </ul>
          <div className="mt-4">
            <Button onClick={w.canAct ? publish : w.connect} disabled={w.canAct ? !w.actor || !ready || tooMuch || poor || tx.busy : w.connecting}>
              {w.canAct ? `Lock $${locked ? f7(locked) : "—"} and publish` : "Connect wallet"}
            </Button>
          </div>
          {tooMuch && <p className="mt-3 text-sm">You can lock at most ${f7(limit)} in one offer now.</p>}
          {!price && !start && <p className="mt-3 text-sm">There is no live price for {P.noun} right now, so the offer cannot be filled in.</p>}
          {!!k && !!price && k > price && <p className="mt-3 text-sm">Your cover begins above the price now: you would already owe the difference.</p>}
          <p className="mt-4 text-sm text-slab-mute">In between you lose a part. You can take the offer back until somebody accepts it; the contract holds the money, not SIDERIQ.</p>
        </section>
      </div>
      <TopUp actor={w.actor} short={poor && !tooMuch} onSent={onDone} />
      <TxStatus s={tx} />
      {mine.length > 0 && (
        <Card title="Your open offers">
          <ul className="-my-3 divide-y divide-line">
            {mine.map((o) => (
              <li key={`${o.contract}${o.id}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span>
                  <span className="block text-fg">${f7(o.money)} locked for {P.noun} below ${fpx(o.high)}, until {until(o.expiry, !!P.fixture)}</span>
                  <span className="block text-sm text-mute">{Number(o.valid) <= Date.now() / 1000 ? "Nobody took it in time" : o.sold ? "Partly sold; this is the rest" : "Waiting for somebody"}</span>
                </span>
                <Button kind="ghost" onClick={() => takeBack(o.contract, o.id)} disabled={tx.busy}>Take it back</Button>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-mute">Another account can take these under <Link href="/options" className="font-medium text-accent hover:underline">I have {P.noun}</Link>.</p>
        </Card>
      )}
    </div>
  );
}
