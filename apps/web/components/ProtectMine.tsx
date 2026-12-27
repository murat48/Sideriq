"use client";
import { useState } from "react";
import Link from "next/link";
import { Addr, Advanced, Button, Card, Empty, TxStatus, useAsync, useTx } from "./ui";
import { least } from "./AmountHelp";
import { Choice, Outcome } from "./Choices";
import { SplitTable } from "./SplitTable";
import { useAct } from "@/lib/act";
import { D } from "@/lib/config";
import { DEFAULT_WITHDRAW_LIMITS, evmSpendLimit } from "@/lib/evmAccount";
import { S7, f7, fpx, rel, usd2 } from "@/lib/format";
import { isSimple, type Deal } from "@/lib/gains";
import { usePrepareGain } from "@/lib/prepare";
import type { Product } from "@/lib/products";
import { askDemoShare } from "@/lib/quotes";
import { addr, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

export const until = (t: bigint, short: boolean) =>
  new Date(Number(t) * 1000).toLocaleString("en-US", short ? { hour: "2-digit", minute: "2-digit", hour12: false } : { month: "short", day: "numeric", year: "numeric" });

/** The owner's side: pick somebody who protects you, see the most to lose, lock the asset. */
export function ProtectMine({ product: P, deals, error, spot, owned, refresh, onDone }: {
  product: Product; deals: Deal[] | null; error: string | null; spot: bigint | null; owned: bigint | null; refresh: () => Promise<unknown>; onDone: () => void;
}) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepareGain(P);
  const [sel, setSel] = useState<bigint | null>(null);
  const [all, setAll] = useState(false);
  const [done, setDone] = useState(false);
  const [asking, setAsking] = useState<string | null>(null); // "…" while the demo bot opens an offer, or why it did not
  const short = !!P.fixture;

  const now = Date.now() / 1000;
  const items = (deals ?? [])
    .filter((d) => d.status[0] === "Open" && d.terms.instrument === P.id && Number(d.terms.valid_until) > now && isSimple(d.terms))
    .sort((a, b) => Number(a.seller === D.demo_writer) - Number(b.seller === D.demo_writer) || Number(b.id - a.id));
  const d = items.find((x) => x.id === sel) ?? items[0] ?? null;
  const t = d?.terms;
  const shown = all ? items : items.slice(0, Math.max(4, d ? items.indexOf(d) + 1 : 0));
  // measured from the price now: it may have moved since the offer was made
  const from = (x: Deal) => spot ?? (x.terms.floor + x.terms.gain_from) / 2n;
  const part = (x: Deal) => {
    const f = from(x);
    const usd = (v: bigint) => (v > 0n ? (x.terms.qty * v) / S7 : 0n);
    return { lose: usd(f - x.terms.floor), keep: usd(x.terms.gain_from - f), worth: usd(f) };
  };

  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? { lim: await evmSpendLimit(w.actor, P.token) } : null), [w.actAs, w.actor, P.token, owned], 30_000);
  const base = DEFAULT_WITHDRAW_LIMITS[P.id];
  const lim = !cap.data ? null : cap.data.lim ? least(cap.data.lim.perTx, cap.data.lim.perDay - cap.data.lim.spentToday) : base ? least(base.perTx, base.perDay) : null;
  const missing = !!t && owned !== null && owned < t.qty;
  const problem = !d || !t || !w.actor ? null
    : d.seller === w.actor ? "This is your own offer. Another account can take it here."
      : missing ? `You need ${f7(t.qty, P.qtyDp)} ${P.unit} of ${P.noun} for this offer. You have ${f7(owned, P.qtyDp)}.`
        : lim !== null && lim < t.qty ? `Your account can move at most ${f7(lim, P.qtyDp)} ${P.unit} of ${P.noun} now.` : null;

  async function ask() {
    setAsking("…");
    try {
      setSel(await askDemoShare(P.id));
      await refresh();
      setDone(false);
      setAsking(null);
    } catch (e) {
      setAsking((e as Error).message);
    }
  }
  async function take() {
    if (!d || !w.actor || problem) return;
    const who = w.actor;
    const r = await tx.run(async (st) => {
      await prepare(who, true, st);
      return act(D.gain_share, "accept", [addr(who), u64(d.id)], st);
    });
    if (r) {
      setDone(true);
      setSel(null);
      onDone();
    }
  }
  const mine = d && part(d);

  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
      <Card title="Who protects you?">
        {items.length === 0 && !deals && <Empty>{error ? "The offers could not be loaded." : "Loading offers…"}</Empty>}
        {items.length > 0 && (
          <div role="radiogroup" aria-label="Offers" className="space-y-2">
            {shown.map((x) => (
              <Choice
                key={String(x.id)}
                selected={d?.id === x.id}
                onSelect={() => { setSel(x.id); setDone(false); }}
                title={`${f7(x.terms.qty, P.qtyDp)} ${P.unit}, worth $${usd2(part(x).worth)}`}
                sub={<>Until {until(x.terms.expiry, short)} ({rel(x.terms.expiry)}) · {x.seller === w.actor ? "your offer" : x.seller === D.demo_writer ? "demo bot" : <>by <Addr a={x.seller} n={4} /></>}</>}
                side={<><strong className="block">${usd2(part(x).lose)}</strong>most to lose</>}
              />
            ))}
            {shown.length < items.length && <Button kind="ghost" onClick={() => setAll(true)}>Show all {items.length}</Button>}
          </div>
        )}
        {deals && !items.some((x) => x.seller !== w.actor) && (
          <div className={items.length ? "mt-4" : ""}>
            <p className="mb-3 text-sm text-fg">Nobody else offers this right now. Try it with our demo bot: it protects about $200 of {P.noun} for {short ? "7 minutes" : "a week"}.</p>
            <Button onClick={ask} disabled={asking === "…"}>{asking === "…" ? "Opening an offer…" : "Get an offer from the demo bot"}</Button>
            {short && <p className="mt-2 text-sm text-mute">The price is simulated. Start at 20:00, 20:10, 20:20… to see a fall, at 20:05, 20:15… to see a gain.</p>}
            {asking && asking !== "…" && <p className="mt-2 text-sm text-bad">{asking}</p>}
          </div>
        )}
      </Card>

      {d && t && mine && (
        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">Your {f7(t.qty, P.qtyDp)} {P.unit} of {P.noun}</h2>
          <ul className="mt-2 divide-y divide-paper/15">
            <Outcome when="You can lose at most" what={`$${usd2(mine.lose)}`} note={`below $${fpx(t.floor)} the seller pays the rest`} bad />
            <Outcome when="The first gain is yours" what={`$${usd2(mine.keep)}`} note={`up to $${fpx(t.gain_from)}`} />
            <Outcome when="Any gain above that" what="Half and half" note="shared with the seller" />
          </ul>
          <SplitTable t={t} from={from(d)} name={P.name} you="owner" />
          <div className="mt-5">
            <Button onClick={w.canAct ? take : w.connect} disabled={w.canAct ? !w.actor || !!problem || tx.busy : w.connecting}>
              {w.canAct ? `Lock ${f7(t.qty, P.qtyDp)} ${P.unit}` : "Connect wallet"}
            </Button>
          </div>
          {problem && <p className="mt-3 text-sm">{problem}{missing && d.seller !== w.actor && <> <Link href="/protected" className="font-semibold underline">Buy {P.noun}</Link></>}</p>}
          <p className="mt-4 text-sm text-slab-mute">
            You pay nothing now. Your {P.noun} stays locked until {until(t.expiry, short)}, and only the price {short ? "at that moment" : "on that day"} counts.
          </p>
        </section>
      )}
      <div className="space-y-3 lg:col-span-2">
        {done && <p className="text-base text-fg">Done. The result arrives by itself a few minutes after the date, in <Link href="/portfolio" className="font-medium text-accent hover:underline">My gold</Link>.</p>}
        <TxStatus s={tx} />
        {d && (
          <Advanced title="More about this offer">
            <p className="text-sm text-mute">
              Offer #{String(d.id)} by <Addr a={d.seller} />, who has locked ${f7(d.locked)}. Settlement price: {d.oracle.feeds.map((f) => f.label).join(", ")}. If there is no valid price, both sides get back what they locked. The seller&apos;s half is paid in {P.id}. The contract holds both sides; SIDERIQ takes no fee.
            </p>
          </Advanced>
        )}
      </div>
    </div>
  );
}
