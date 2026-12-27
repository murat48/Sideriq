"use client";
import { useState } from "react";
import Link from "next/link";
import { Addr, Advanced, Button, Card, Empty, TxStatus, useTx } from "./ui";
import { useDollarRoom } from "./AmountHelp";
import { Choice, Outcome } from "./Choices";
import { until } from "./ProtectMine";
import { SplitTable } from "./SplitTable";
import { TopUp } from "./TopUp";
import { useAct } from "@/lib/act";
import { D } from "@/lib/config";
import { f7, fpx, rel, usd2 } from "@/lib/format";
import { fairKeep, isEven, isLimit, splitAt, worth, type Deal } from "@/lib/gains";
import { usePrepareGain } from "@/lib/prepare";
import type { Product } from "@/lib/products";
import { askDemoBot, useDemoBot } from "@/lib/quotes";
import { addr, i128, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

/** The other side: pick somebody's listing, see what it can earn and cost, lock dollars. */
export function CoverSomebody({ product: P, deals, error, spot, usd, refresh, onDone }: {
  product: Product; deals: Deal[] | null; error: string | null; spot: bigint | null; usd: bigint | null; refresh: () => Promise<unknown>; onDone: () => Promise<unknown>;
}) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepareGain(P);
  const dollars = useDollarRoom(usd);
  const [sel, setSel] = useState<bigint | null>(null);
  const [all, setAll] = useState(false);
  const [done, setDone] = useState(false);
  const [asking, setAsking] = useState<string | null>(null); // "…" while the demo bot lists something, or why it did not
  const short = !!P.fixture;
  const bot = useDemoBot();

  const now = Date.now() / 1000;
  const open = (deals ?? []).filter((d) => d.status[0] === "Open" && d.terms.instrument === P.id && Number(d.terms.valid_until) > now && (isEven(d.terms) || isLimit(d.terms)));
  const items = open.filter((d) => d.owner !== w.actor)
    .sort((a, b) => Number(a.owner === D.demo_writer) - Number(b.owner === D.demo_writer) || Number(b.id - a.id));
  const d = items.find((x) => x.id === sel) ?? items[0] ?? null;
  const t = d && spot ? splitAt(d.terms, spot) : null;
  const shown = all ? items : items.slice(0, Math.max(4, d ? items.indexOf(d) + 1 : 0));
  // the price can move before the transaction runs; what is not needed comes back in the same transaction
  const max = t ? (t.locked * 105n) / 100n : 0n;
  const poor = !!t && usd !== null && usd < max;
  const tooMuch = !!t && dollars.limit !== null && dollars.limit < max;
  const even = !!d && isEven(d.terms);
  const fair = d && !even ? fairKeep(P, d.terms.loss_bps, Number(d.terms.expiry) - now) : null;

  async function ask() {
    setAsking("…");
    try {
      setSel(await askDemoBot({ list: true }));
      await refresh();
      setDone(false);
      setAsking(null);
    } catch (e) {
      setAsking((e as Error).message);
    }
  }
  async function take() {
    if (!d || !t || !w.actor || poor || tooMuch) return;
    const who = w.actor;
    const r = await tx.run(async (st) => {
      await prepare(who, false, st);
      return act(D.gain_share, "accept", [addr(who), u64(d.id), i128(max)], st);
    });
    if (r) {
      setDone(true);
      setSel(null);
      await onDone();
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
      <Card title="Whose loss do you cover?">
        {items.length === 0 && !deals && <Empty>{error ? "The listings could not be loaded." : "Loading listings…"}</Empty>}
        {items.length > 0 && (
          <div role="radiogroup" aria-label="Listings" className="space-y-2">
            {shown.map((x) => (
              <Choice
                key={String(x.id)}
                selected={d?.id === x.id}
                onSelect={() => { setSel(x.id); setDone(false); }}
                title={<>{f7(x.terms.qty, P.qtyDp)} {P.unit}{spot && `, worth $${usd2(worth(x.terms.qty, spot))}`}</>}
                sub={<>Until {until(x.terms.expiry, short)} ({rel(x.terms.expiry)}) · {x.owner === D.demo_writer ? "demo bot" : <>by <Addr a={x.owner} n={4} /></>}</>}
                side={isEven(x.terms) ? <><strong className="block">half and half</strong>gains and losses</> : <><strong className="block">after {x.terms.loss_bps / 100}%</strong>you pay for a fall</>}
              />
            ))}
            {shown.length < items.length && <Button kind="ghost" onClick={() => setAll(true)}>Show all {items.length}</Button>}
          </div>
        )}
        {deals && items.length === 0 && (
          <>
            <p className="text-base text-fg">{open.length ? `Only your own listing is open. Another account can take it here.` : `Nobody has listed ${P.noun} right now.`}</p>
            {short && bot === false ? (
              <p className="mt-2 text-sm text-mute">To try this side, list a little demo gold with a second account in another browser profile, then take it here within a minute; after that our demo bot takes it.</p>
            ) : short ? (
              <div className="mt-4">
                <Button onClick={ask} disabled={asking === "…"}>{asking === "…" ? "Opening a listing…" : "Get a listing from the demo bot"}</Button>
                <p className="mt-2 text-sm text-mute">Try this side alone: it ends in about 7 minutes. The price is simulated.</p>
                {asking && asking !== "…" && <p className="mt-2 text-sm text-bad">{asking}</p>}
              </div>
            ) : <p className="mt-2 text-sm text-mute">Choose Demo gold to try this side alone.</p>}
          </>
        )}
      </Card>

      {d && (
        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">You cover {f7(d.terms.qty, P.qtyDp)} {P.unit} of {P.noun}</h2>
          {t ? (
            <>
              <ul className="mt-2 divide-y divide-paper/15">
                {even ? (
                  <>
                    <Outcome when="If the price rises" what="Half is yours" note="of the whole gain" />
                    <Outcome when="If the price falls" what="You pay half" note="of the whole fall" bad />
                  </>
                ) : (
                  <>
                <Outcome when={`${P.name} rises above $${fpx(t.gain_from)}`} what="Half is yours" note="of the gain above that price" />
                <Outcome when="It stays in between" what="$0" note="you get all your dollars back" bad />
                <Outcome when={`It falls below $${fpx(t.floor)}`} what="You pay" note="the rest of the fall" bad />
                  </>
                )}
              </ul>
              <SplitTable t={t} name={P.name} you="seller" />
            </>
          ) : <p className="mt-3 text-base">There is no live price for {P.noun} right now. A deal can start only at a live price, so try again when the market is open.</p>}
          <div className="mt-5">
            <Button onClick={w.canAct ? take : w.connect} disabled={w.canAct ? !w.actor || !t || poor || tooMuch || tx.busy : w.connecting}>
              {w.canAct ? `Lock ${t ? `$${usd2(t.locked)}` : "dollars"} and cover it` : "Connect wallet"}
            </Button>
          </div>
          {tooMuch && <p className="mt-3 text-sm">Your account can send at most ${f7(dollars.limit)} now.</p>}
          <p className="mt-4 text-sm text-slab-mute">
            You can lose all ${t ? usd2(t.locked) : "—"}, but only if the price goes to zero. {even ? "Both sides get and give the same. " : fair !== null && d.terms.keep_bps <= fair
              ? short ? "The price is simulated. " : "By our estimate, this listing is balanced: your half of the gains is worth about as much as the falls you cover. "
              : "By our estimate, this listing favours the owner. "}
            It starts at the price of this moment. Your dollars come back {short ? "after" : "on"} {until(d.terms.expiry, short)}, less what you owe.
          </p>
        </section>
      )}
      <div className="space-y-3 lg:col-span-2">
        <TopUp actor={w.actor} short={poor && !tooMuch} onSent={onDone} />
        {done && <p className="text-base text-fg">Done. The result arrives by itself a few minutes after the date, in <Link href="/portfolio" className="font-medium text-accent hover:underline">My gold</Link>.</p>}
        <TxStatus s={tx} />
        {d && (
          <Advanced title="More about this listing">
            <p className="text-sm text-mute">
              Listing #{String(d.id)} by <Addr a={d.owner} />, who has locked {f7(d.terms.qty, 7)} {P.id}. Settlement price: {d.oracle.feeds.map((f) => f.label).join(", ")}. If there is no valid price, both sides get back what they locked. Your half of a gain is paid in {P.id}. Up to 5% more dollars are sent in case the price moves, and what is not needed returns in the same transaction. The contract holds both sides; SIDERIQ takes no fee.
            </p>
          </Advanced>
        )}
      </div>
    </div>
  );
}
