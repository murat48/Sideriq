"use client";
import { useState } from "react";
import Link from "next/link";
import { Button, Card, Input, TxStatus, useAsync, useTx } from "./ui";
import { AmountHelp, least } from "./AmountHelp";
import { Chip, Choice, Outcome, Question } from "./Choices";
import { DatePicker } from "./DatePicker";
import { SplitTable } from "./SplitTable";
import { useAct } from "@/lib/act";
import { D } from "@/lib/config";
import { DEFAULT_WITHDRAW_LIMITS, evmSpendLimit } from "@/lib/evmAccount";
import { f7, fpx, safeP7, usd2 } from "@/lib/format";
import { EVEN, HALF_BPS, fairKeep, isEven, splitAt, worth, type Deal } from "@/lib/gains";
import { usePrepareGain } from "@/lib/prepare";
import type { Product } from "@/lib/products";
import { MAX_COLLATERAL, askDemoBot, useDemoBot, useGuaranteeDate } from "@/lib/quotes";
import { addr, i128, struct, sym, u32, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

export const until = (t: bigint, short: boolean) =>
  new Date(Number(t) * 1000).toLocaleString("en-US", short ? { hour: "2-digit", minute: "2-digit", hour12: false } : { month: "short", day: "numeric", year: "numeric" });

/** "12.5" percent as 1250 basis points; null while it makes no sense. */
const bps = (s: string) => (/^\d{1,2}([.,]\d)?$/.test(s.trim()) ? Math.round(Number(s.trim().replace(",", ".")) * 10) * 10 : null);
/** A first answer for each product: worth roughly $200, and a loss that fits how much its price moves. */
const START: Record<string, [qty: string, loss: string]> = { TGOLD: ["0.05", "5"], TGOLDSIM: ["0.05", "2"], TSILVER: ["3", "10"], TEUR: ["180", "2"], TBOND: ["180", "2"] };
const WEEK = 7 * 86400;

/** The owner's side: how much, the most to lose, until when. Publishes a listing that somebody with dollars can take. */
export function ProtectMine({ product: P, deals, spot, owned, onDone }: {
  product: Product; deals: Deal[] | null; spot: bigint | null; owned: bigint | null; onDone: () => Promise<unknown>;
}) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepareGain(P);
  const date = useGuaranteeDate();
  const [mins, setMins] = useState(8);
  const [amount, setAmount] = useState(START[P.id]?.[0] ?? "1");
  const [loss, setLoss] = useState(START[P.id]?.[1] ?? "10");
  const [even, setEven] = useState(false);
  const [asking, setAsking] = useState<bigint | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const short = !!P.fixture;
  const bot = useDemoBot();

  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? { lim: await evmSpendLimit(w.actor, P.token) } : null), [w.actAs, w.actor, P.token, owned], 30_000);
  const base = DEFAULT_WITHDRAW_LIMITS[P.id];
  const lim = !cap.data ? null : cap.data.lim ? least(cap.data.lim.perTx, cap.data.lim.perDay - cap.data.lim.spentToday) : base ? least(base.perTx, base.perDay) : null;
  const room = owned === null ? null : lim === null ? owned : least(owned, lim);

  const qty = safeP7(amount), lossBps = bps(loss);
  const ok = even || (lossBps !== null && lossBps >= 100 && lossBps <= 5_000);
  const secs = short ? mins * 60 : date.expiry ? date.expiry - Date.now() / 1000 : null;
  const fair = !even && ok && secs ? fairKeep(P, lossBps!, secs) : null;
  const terms = ok && qty && secs ? { qty, ...(even ? EVEN : { loss_bps: lossBps!, cover_bps: 10_000, keep_bps: fair ?? 0, share_bps: HALF_BPS }) } : null;
  const t = terms && spot ? splitAt(terms, spot) : null;
  const keep = t ? worth(t.qty, t.gain_from - t.from) : 0n;
  const missing = !!qty && owned !== null && owned < qty;
  const problem = !w.actor ? null
    : missing ? `You have ${f7(owned, P.qtyDp)} ${P.unit} of ${P.noun}.`
      : qty && lim !== null && lim < qty ? `Your account can move at most ${f7(lim, P.qtyDp)} ${P.unit} of ${P.noun} now.`
        : t && t.locked > MAX_COLLATERAL ? `One listing can be worth about $${f7(MAX_COLLATERAL)} at most.` : null;

  async function publish() {
    if (!terms || problem || !w.actor) return;
    const who = w.actor;
    setNote(null);
    const r = await tx.run(async (st) => {
      await prepare(who, true, st);
      const now = Math.floor(Date.now() / 1000);
      // the simulated price has a record every 30 seconds
      const expiry = short ? Math.ceil((now + mins * 60) / 30) * 30 : date.expiry!;
      // the split is balanced for this length, so a listing does not wait until most of it is over
      const valid = short ? expiry - 60 : now + Math.min(WEEK, Math.floor((expiry - now) / 2));
      return act(D.gain_share, "create", [addr(who), struct({
        instrument: sym(P.id), qty: i128(terms.qty), loss_bps: u32(terms.loss_bps), cover_bps: u32(terms.cover_bps), keep_bps: u32(terms.keep_bps), share_bps: u32(terms.share_bps), expiry: u64(expiry), valid_until: u64(valid),
      })], st);
    });
    if (r) await onDone();
  }
  const takeBack = (id: bigint) => tx.run((st) => act(D.gain_share, "cancel", [addr(w.actor!), u64(id)], st)).then(onDone);
  async function askBot(id: bigint) {
    setAsking(id);
    setNote(null);
    try {
      await askDemoBot({ protect: String(id) });
      setNote({ ok: true, text: `Our demo bot covers your ${P.noun} now.` });
      await onDone();
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    }
    setAsking(null);
  }

  const now = Date.now() / 1000;
  const mine = (deals ?? []).filter((d) => d.owner === w.actor && d.status[0] === "Open" && d.terms.instrument === P.id).reverse();

  return (
    <div className="space-y-4">
      {(mine.length > 0 || note) && (
        <Card title="Your listings">
          <ul className="-my-3 divide-y divide-line">
            {mine.map((d) => {
              const late = Number(d.terms.valid_until) <= now;
              return (
                <li key={String(d.id)} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <span>
                    <span className="block text-fg">{f7(d.terms.qty, P.qtyDp)} {P.unit} of {P.noun}, {isEven(d.terms) ? "all gains and losses half and half" : `lose at most ${d.terms.loss_bps / 100}%`}, until {until(d.terms.expiry, short)}</span>
                    <span className="block text-sm text-mute">{late ? "Nobody took it in time" : "Waiting for somebody with dollars. Until then the whole loss is yours."}{!late && short && " If nobody takes it, our demo bot does after about a minute and a half (up to $500)."}</span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {!late && bot && <Button onClick={() => askBot(d.id)} disabled={asking !== null || tx.busy}>{asking === d.id ? "Asking…" : "Let our demo bot take it"}</Button>}
                    <Button kind="ghost" onClick={() => takeBack(d.id)} disabled={asking !== null || tx.busy}>Take it back</Button>
                  </span>
                </li>
              );
            })}
          </ul>
          {note && <p className={`${mine.length ? "mt-4" : ""} text-base ${note.ok ? "text-fg" : "text-bad"}`}>{note.text}{note.ok && <> The result arrives by itself a few minutes after the date, in <Link href="/portfolio" className="font-medium text-accent hover:underline">My gold</Link>.</>}</p>}
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="New listing">
          <div className="space-y-6">
            <div>
              <Question label={`1. How much ${P.noun}?`} note={P.unit}>
                <Input inputMode="decimal" aria-label={`Amount of ${P.noun}`} value={amount} onChange={(e) => setAmount(e.target.value)} className="!text-lg font-semibold" />
              </Question>
              <AmountHelp room={room} dp={P.qtyDp} value={amount} onPick={setAmount}>
                {t ? <>Worth <strong>${usd2(worth(t.qty, t.from))}</strong> now. </> : null}You have {f7(owned, P.qtyDp)} {P.unit}.
              </AmountHelp>
            </div>
            <Question label="2. How do you share?">
              <div role="radiogroup" aria-label="How do you share?" className="space-y-2">
                <Choice selected={!even} onSelect={() => setEven(false)} title="Limit my loss" sub="You lose at most a set amount. A large gain is shared." />
                <Choice selected={even} onSelect={() => setEven(true)} title="Half and half" sub="Every gain and every loss, whatever the amount." />
              </div>
              {!even && <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="w-full text-sm text-fg">The most you can lose:</span>
                {["2", "5", "10", "20"].map((c) => <Chip key={c} onClick={() => setLoss(c)} active={loss === c}>{c}%</Chip>)}
                <span className="flex w-28 items-center gap-1.5"><Input inputMode="decimal" aria-label="Your own percentage" placeholder="other" value={loss} onChange={(e) => setLoss(e.target.value)} />%</span>
              </div>}
              {!ok && <p className="mt-2 text-sm text-bad">Choose from 1% to 50%.</p>}
            </Question>
            {short ? (
              <Question label="3. Until when?">
                <div className="flex flex-wrap gap-2">{[6, 8, 15].map((x) => <Chip key={x} onClick={() => setMins(x)} active={mins === x}>{x} minutes</Chip>)}</div>
              </Question>
            ) : <DatePicker d={date} any shown={null} label="3. Until when?" note="only the price on this day counts" shortest />}
          </div>
        </Card>

        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">What can happen</h2>
          <ul className="mt-2 divide-y divide-paper/15">
            {even ? (
              <>
                <Outcome when="If the price rises" what="Half is yours" note="the other half goes to the other side" />
                <Outcome when="If the price falls" what="You lose half" note="the other side pays the other half" bad />
              </>
            ) : (
              <>
                <Outcome when="You can lose at most" what={t ? `$${usd2(worth(t.qty, t.from - t.floor))}` : ok ? `${lossBps! / 100}%` : "—"} note="the other side pays the rest of a fall" bad />
                {fair !== null && fair > 0 && <Outcome when="The first gain is yours" what={t ? `$${usd2(keep)}` : `${fair / 100}%`} note={t ? `up to $${fpx(t.gain_from)}` : "of the price when it starts"} />}
                <Outcome when={fair ? "Any gain above that" : "Any gain"} what="Half and half" note="shared with the other side" />
              </>
            )}
          </ul>
          {t && <SplitTable t={t} name={P.name} you="owner" unit={P.unit} dp={P.qtyDp} />}
          <div className="mt-5">
            <Button onClick={w.canAct ? publish : w.connect} disabled={w.canAct ? !w.actor || !terms || !!problem || tx.busy : w.connecting}>
              {w.canAct ? `Lock ${qty ? f7(qty, P.qtyDp) : "—"} ${P.unit} and publish` : "Connect wallet"}
            </Button>
          </div>
          {problem && <p className="mt-3 text-sm">{problem}{missing && <> <Link href="/protected" className="font-semibold underline">Buy {P.noun}</Link></>}</p>}
          <p className="mt-4 text-sm text-slab-mute">
            {even ? "Both sides get and give the same. There is no limit: if the price falls a lot, you still lose half of the fall. "
              : short ? "The price is simulated, so both amounts are equal here. "
              : terms && fair === null ? "This is not balanced: for so small a loss over so long a time, even half of every gain does not pay for the risk. Choose a larger loss or an earlier date, or nobody may take it. "
                : "The first gain is set so that both sides get about as much as they give for this length of time. It is an estimate. "}
            It starts at the price when somebody accepts. Until then you can take your {P.noun} back.
          </p>
          <p className="mt-3 text-sm text-slab-mute">After a {even ? "" : "large "}gain, the other side&apos;s half is taken from your {P.noun}: you have a little less of it, worth more than before. You can buy that part back with dollars in My gold. If you will keep your {P.noun} for years, you do not need this.</p>
        </section>
      </div>
      <TxStatus s={tx} />
    </div>
  );
}
