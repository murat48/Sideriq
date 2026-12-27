"use client";
import { useState } from "react";
import Link from "next/link";
import { Button, Card, Input, TxStatus, useTx } from "./ui";
import { AmountHelp, least, useDollarRoom } from "./AmountHelp";
import { Chip, Outcome, Question } from "./Choices";
import { DatePicker } from "./DatePicker";
import { until } from "./ProtectMine";
import { SplitTable } from "./SplitTable";
import { TopUp } from "./TopUp";
import { useAct } from "@/lib/act";
import { D } from "@/lib/config";
import { S7, f7, fpx, safeP7, usd2 } from "@/lib/format";
import { HALF_BPS, NO_LIMIT, type Deal } from "@/lib/gains";
import { usePrepareGain } from "@/lib/prepare";
import type { Product } from "@/lib/products";
import type { Offer } from "@/lib/protocol";
import { MAX_COLLATERAL, useGuaranteeDate } from "@/lib/quotes";
import { addr, i128, struct, sym, u32, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

/** "12.5" percent as 125; null while it makes no sense. */
const tenths = (s: string) => (/^\d{1,2}([.,]\d)?$/.test(s.trim()) ? Math.round(Number(s.trim().replace(",", ".")) * 10) : null);
/** What an owner usually carries alone; the euro and the bond token hardly move. */
const USUAL: Record<string, string> = { TGOLDSIM: "2", TEUR: "2", TBOND: "2" };

/** The seller's side: how much money, how much the owner carries alone, and until when. */
export function CoverSomebody({ product: P, price, offers, deals, usd, onDone }: {
  product: Product; price: bigint | null; offers: Offer[] | null; deals: Deal[] | null; usd: bigint | null; onDone: () => void;
}) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepareGain(P);
  const date = useGuaranteeDate();
  const [mins, setMins] = useState(6);
  const [money, setMoney] = useState("180");
  const [own, setOwn] = useState(USUAL[P.id] ?? "10");

  const dollars = useDollarRoom(usd);
  const limit = dollars.limit === null ? MAX_COLLATERAL : least(MAX_COLLATERAL, dollars.limit);
  const room = usd === null ? null : least(usd, limit);
  const m = safeP7(money), pct = tenths(own);
  const ok = pct !== null && pct >= 10 && pct <= 500;
  const floor = price && ok ? (price * BigInt(1_000 - pct)) / 1_000n : null;
  // the money covers this much down to a price of zero; the contract rounds what it locks up
  const lockFor = (n: bigint) => (n * floor! + S7 - 1n) / S7;
  const full = floor && m ? (m * S7 + floor - 1n) / floor : 0n;
  const qty = full > 0n && lockFor(full) > (room ?? MAX_COLLATERAL) ? full - 1n : full;
  const locked = qty > 0n ? lockFor(qty) : null;
  const t = floor && price && qty > 0n ? { qty, floor, low: 0n, gain_from: (price * BigInt(1_000 + pct!)) / 1_000n, share_bps: HALF_BPS, max_gain: NO_LIMIT } : null;
  const ownUsd = t && price ? (t.qty * (price - t.floor)) / S7 : null;
  const tooMuch = !!locked && locked > limit;
  const poor = !!locked && usd !== null && usd < locked;
  const ready = !!t && (P.fixture || !!date.expiry);

  async function publish() {
    if (!ready || !t || !w.actor) return;
    const who = w.actor;
    const res = await tx.run(async (st) => {
      await prepare(who, false, st);
      // the simulated price has a record every 30 seconds
      const expiry = P.fixture ? Math.ceil((Date.now() / 1000 + mins * 60) / 30) * 30 : date.expiry!;
      return act(D.gain_share, "create", [addr(who), struct({
        instrument: sym(P.id), qty: i128(t.qty), floor: i128(t.floor), low: i128(t.low), gain_from: i128(t.gain_from), share_bps: u32(t.share_bps), max_gain: i128(t.max_gain),
        expiry: u64(expiry), valid_until: u64(expiry - 60),
      })], st);
    });
    if (res) onDone();
  }
  const takeBack = (contract: string, id: bigint) => tx.run((st) => act(contract, contract === D.gain_share ? "cancel" : "cancel_offer", [addr(w.actor!), u64(id)], st)).then(onDone);

  // floors sold for a fee earlier can still be taken back here
  const mine = [
    ...(offers ?? []).filter((o) => o.writer === w.actor && o.status[0] === "Open" && o.instrument === P.id && o.qty_filled < o.qty_total)
      .map((o) => ({ contract: D.options_market, id: o.id, high: o.payoff[1], valid: o.valid_until, expiry: o.expiry, money: o.collateral_total - o.collateral_assigned })),
    ...(deals ?? []).filter((d) => d.seller === w.actor && d.status[0] === "Open" && d.terms.instrument === P.id)
      .map((d) => ({ contract: D.gain_share, id: d.id, high: d.terms.floor, valid: d.terms.valid_until, expiry: d.terms.expiry, money: d.locked })),
  ].sort((a, b) => Number(b.expiry - a.expiry));

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="Your offer">
          <div className="space-y-6">
            <div>
              <Question label="1. How many dollars do you lock?" note="you get them back, less what you owe">
                <Input inputMode="decimal" aria-label="Dollars to lock" value={money} onChange={(e) => setMoney(e.target.value)} className="!text-lg font-semibold" />
              </Question>
              <AmountHelp room={room} dp={2} value={money} onPick={setMoney}>
                {t && price ? <>This protects <strong>{f7(t.qty, P.qtyDp)} {P.unit}</strong> of {P.noun}, worth ${usd2((t.qty * price) / S7)}. </> : null}You have {f7(usd)} TESTUSD.
              </AmountHelp>
            </div>
            <Question label="2. Which part belongs to the owner alone?" note="of a fall and of a gain">
              <div className="flex flex-wrap items-center gap-2">
                {["2", "5", "10", "20"].map((c) => <Chip key={c} onClick={() => setOwn(c)} active={own === c}>{c}%</Chip>)}
                <span className="flex w-28 items-center gap-1.5"><Input inputMode="decimal" aria-label="Your own percentage" placeholder="other" value={own} onChange={(e) => setOwn(e.target.value)} />%</span>
              </div>
              <p className={`mt-2 text-sm ${ok ? "text-mute" : "text-bad"}`}>
                {!ok ? "Choose from 1% to 50%." : ownUsd === null ? "The owner carries the first part of a fall and keeps the first part of a gain." : <>The owner loses at most ${usd2(ownUsd)} and keeps the first ${usd2(ownUsd)} of a gain. Beyond that you pay for a fall and get half of a gain.</>}
              </p>
            </Question>
            {P.fixture ? (
              <Question label="3. Until when?">
                <div className="flex flex-wrap gap-2">{[6, 8, 15].map((x) => <Chip key={x} onClick={() => setMins(x)} active={mins === x}>{x} minutes</Chip>)}</div>
              </Question>
            ) : <DatePicker d={date} any shown={null} label="3. Until when?" note="only the price on this day counts" shortest />}
          </div>
        </Card>

        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">What can happen</h2>
          <ul className="mt-2 divide-y divide-paper/15">
            <Outcome when={`${P.name} rises above $${t ? fpx(t.gain_from) : "—"}`} what="Half is yours" note={`of the gain above that price, paid in ${P.id}`} />
            <Outcome when={`It ends from $${t ? fpx(t.floor) : "—"} to $${t ? fpx(t.gain_from) : "—"}`} what="$0" note="you get all your dollars back" bad />
            <Outcome when={`It falls below $${t ? fpx(t.floor) : "—"}`} what="You pay" note={`the rest of the fall; all $${locked ? f7(locked) : "—"} only if it goes to zero`} bad />
          </ul>
          {t && price && <SplitTable t={t} from={price} name={P.name} you="seller" />}
          <div className="mt-5">
            <Button onClick={w.canAct ? publish : w.connect} disabled={w.canAct ? !w.actor || !ready || tooMuch || poor || tx.busy : w.connecting}>
              {w.canAct ? `Lock $${locked ? f7(locked) : "—"} and publish` : "Connect wallet"}
            </Button>
          </div>
          {tooMuch && <p className="mt-3 text-sm">You can lock at most ${f7(limit)} in one offer now.</p>}
          {!price && <p className="mt-3 text-sm">There is no live price for {P.noun} right now, so an offer cannot be made.</p>}
          <p className="mt-4 text-sm text-slab-mute">You pay for all of a large fall but get only half of a large gain, so this suits you if you expect the price to rise. You can take the offer back until somebody accepts it. The contract holds the money, not SIDERIQ.</p>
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
                  <span className="block text-sm text-mute">{Number(o.valid) <= Date.now() / 1000 ? "Nobody took it in time" : "Waiting for somebody"}</span>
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
