"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { AmountHelp, least, useDollarRoom } from "@/components/AmountHelp";
import { MarketClosed } from "@/components/MarketClosed";
import { TopUp } from "@/components/TopUp";
import { DatePicker } from "@/components/DatePicker";
import { Chip, Outcome, Question } from "@/components/Choices";
import { MAX_COLLATERAL, askDemoFloor, useGuaranteeDate } from "@/lib/quotes";
import { PayoffChart } from "@/components/PayoffChart";
import { GainShare } from "@/components/GainShare";
import { D } from "@/lib/config";
import { f7, fpx, maxPayoutPerUnit, payoffLabel, rel, safeP7, ts, type PayoffNative } from "@/lib/format";
import { allOffers, marketConfig, quoteFill, spotPrice, type Offer } from "@/lib/protocol";
import { addr, balance, enumVal, i128, none, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { ProductPicker, useProduct, type Product } from "@/lib/products";

const S7 = 10_000_000n;

/** `/options` buys a floor, `/options?sell=1` sells one, `/options?share=1` replaces the fee with a part of the rise. */
export default function Page() {
  return (
    <Suspense>
      <Options />
    </Suspense>
  );
}

function Options() {
  const query = useSearchParams();
  const sharing = query.has("share") && !!D.gain_share;
  const selling = !sharing && query.has("sell");
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const { product: P } = useProduct();
  const offers = useAsync(allOffers, [], 20_000);
  const latest = useAsync(async () => ({ id: P.id, price: (await spotPrice(P.id).catch(() => null))?.price ?? null }), [P.id], P.fixture ? 10_000 : 30_000);
  const spot = latest.data?.id === P.id ? latest.data.price : null; // never the price of the product shown before
  const cfg = useAsync(marketConfig, []);
  const bal = useAsync(async () => (w.actor ? balance(D.testusd, w.actor) : null), [w.actor], 20_000);
  const dollars = useDollarRoom(bal.data ?? null);
  const own = useAsync(async () => (w.actor ? { id: P.id, v: await balance(P.token, w.actor) } : null), [w.actor, P.id], 30_000);
  const owned = own.data?.id === P.id ? own.data.v : null;
  const [sel, setSel] = useState<bigint | null>(null);
  const [typed, setQty] = useState<string | null>(null);
  const [bought, setBought] = useState(false);

  const now = Date.now() / 1000;
  const open = (offers.data ?? []).toReversed().filter((o) => o.status[0] === "Open" && Number(o.valid_until) > now && o.qty_filled < o.qty_total && o.instrument === P.id);
  const selected = open.find((o) => o.id === sel) ?? open[0] ?? null;
  const left = selected ? selected.qty_total - selected.qty_filled : 0n;
  const qty = typed ?? dec(left < S7 / 10n ? left : S7 / 10n); // 0.1, or everything a smaller offer has
  const q = safeP7(qty);
  const buyable = !selected || dollars.room === null ? null : least(left, (dollars.room * S7) / selected.premium_per_unit);
  const tooMany = !!selected && !!q && q > left;
  const quote = useAsync(async () => (selected && q && q > 0n ? quoteFill(selected.id, q).catch((e: Error) => e.message) : null), [selected?.id, qty]);

  const refresh = () => { offers.refresh(); bal.refresh(); };
  const poor = typeof quote.data === "object" && !!quote.data && bal.data != null && bal.data < quote.data[0];

  const [asking, setAsking] = useState<string | null>(null); // "…" while the demo bot opens an offer, or why it did not
  async function ask() {
    setAsking("…");
    try {
      setSel(await askDemoFloor());
      await offers.refresh();
      setAsking(null);
    } catch (e) {
      setAsking((e as Error).message);
    }
  }

  async function fill() {
    if (!selected || !q || !w.actor || typeof quote.data === "string" || !quote.data) return;
    const [premium, fee] = quote.data;
    const r = await tx.run((st) =>
      act(D.options_market, "fill_offer", [addr(w.actor!), addr(w.actor!), u64(selected.id), i128(q), i128(premium + fee)], st),
    );
    if (r) {
      setBought(true);
      refresh();
    }
  }

  return (
    <>
      <PageHeader
        title="Price floors"
        sub="A market between two users: one protects what they own, the other takes the risk for a fee or for a part of the rise. SIDERIQ sets no prices and pays nobody. It keeps 1% of a fee, and nothing of a shared gain."
      />
      <nav aria-label="What do you want to do?" className={`mb-6 grid gap-3 ${D.gain_share ? "lg:grid-cols-3" : "sm:grid-cols-2"}`}>
        <Role href="/options" active={!selling && !sharing} title="Buy a floor" text="You own something and fear a fall. Pay a fee once; if the price is below the floor on the date, you get the difference." />
        <Role href="/options?sell=1" active={selling} title="Sell a floor" text="You think the price will hold. Earn the fee, but lock the payout first and pay the difference if it falls. You choose the most you can lose." />
        {D.gain_share && <Role href="/options?share=1" active={sharing} title="Share the gain" text="No fee. One side covers a fall, and gets an agreed part of a rise in return, up to a limit. The rest of the rise stays with the owner." />}
      </nav>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ProductPicker fixtures />
        <span className="text-xs text-mute">
          {P.blurb} Reference price: {spot ? `$${fpx(spot)}` : "…"} ({P.source}).
        </span>
      </div>
      <MarketClosed />
      {sharing ? (
        <GainShare key={P.id} product={P} refPrice={spot} usd={bal.data ?? null} owned={owned} onDone={() => { bal.refresh(); own.refresh(); }} />
      ) : selling ? (
        <WriteOffer key={P.id} product={P} refPrice={spot} feeBps={cfg.data?.[3] ?? 100} mine={open.filter((o) => o.writer === w.actor)} usd={bal.data ?? null} onDone={refresh} />
      ) : (
      <div className="grid gap-4 lg:grid-cols-5 lg:items-start">
        <div className="min-w-0 space-y-4 lg:col-span-3">
        <Card title="Floors on sale" right={<Button kind="ghost" onClick={offers.refresh}>Refresh</Button>}>
          {offers.error && <p className="text-sm text-bad">{offers.error}</p>}
          {open.length === 0 ? (
            <Empty>{offers.data ? P.fixture ? "No floor is on sale right now. Ask our demo bot for one, or sell one from another account." : `Nobody sells a floor for ${P.noun} right now.` : offers.error ? "The offers could not be loaded." : "Loading offers…"}</Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Floor</th>
                  <th>Seller</th>
                  <th className="num">Available ({P.unit})</th>
                  <th className="num">Price / {P.unit}</th>
                  <th className="num">Max payout / {P.unit}</th>
                  <th>Until</th>
                </tr>
              </thead>
              <tbody>
                {open.map((o) => (
                  <tr key={String(o.id)} onClick={() => setSel(o.id)} className={`cursor-pointer ${selected?.id === o.id ? "bg-accent/5" : "hover:bg-accent/5"}`}>
                    <td>
                      {coverLabel(o.payoff)}{" "}
                      {o.payoff[0] === "PutSpread" && <Badge tone="warn">first {fallCovered(o.payoff)}% only</Badge>}
                      {o.designated_buyer && <Badge tone="warn">private</Badge>}
                    </td>
                    <td>{o.writer === w.actor ? <Badge tone="ok">you</Badge> : o.writer === D.demo_writer ? <span className="text-mute">demo bot</span> : <Addr a={o.writer} n={4} />}</td>
                    <td className="num">{f7(o.qty_total - o.qty_filled, P.qtyDp)}</td>
                    <td className="num">{fpx(o.premium_per_unit)}</td>
                    <td className="num">{fpx(maxPayoutPerUnit(o.payoff))}</td>
                    <td className="text-xs">
                      {P.fixture ? clock(o.expiry) : day(o.expiry)} <span className="text-mute">({rel(o.expiry)})</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {P.fixture && offers.data && !open.some((o) => o.writer !== w.actor) && (
            <div className="mt-4">
              <Button onClick={ask} disabled={asking === "…"}>{asking === "…" ? "Opening an offer…" : "Get a 7-minute floor from the demo bot"}</Button>
              <p className="mt-2 text-sm text-mute">The floor is the price at that moment. The simulated price is a fixed 10-minute wave: ask in the first two minutes of a wave (20:00, 20:10, 20:20…) and it has fallen by the end, so you see a payout. Four to eight minutes in, you see none.</p>
              {asking && asking !== "…" && <p className="mt-2 text-sm text-bad">{asking}</p>}
            </div>
          )}
        </Card>
        {selected && q && typeof quote.data === "object" && quote.data && (
          <PayoffChart product={P} payoff={selected.payoff} qty={q} premium={quote.data[0]} spot={spot ?? undefined} when={P.fixture ? clock(selected.expiry) : day(selected.expiry)} />
        )}
        </div>

        <Card title="Buy this floor" className="lg:col-span-2">
          {!selected ? (
            <Empty>Choose a floor from the list.</Empty>
          ) : (
            <>
              <p className="text-sm text-fg">{coverLabel(selected.payoff)}</p>
              <p className="text-xs text-mute">Until {ts(selected.expiry)}</p>
              {selected.payoff[0] === "PutSpread" && (
                <p className="mt-2 text-sm text-warn">This seller covers only the first {fallCovered(selected.payoff)}% below the floor. If {P.noun} ends below ${fpx(selected.payoff[2])}, the rest of the fall is your loss.</p>
              )}
              <div className="mt-4">
                <Field label={`How much ${P.noun} to protect (${P.unit})`}>
                  <Input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
                </Field>
                <AmountHelp room={buyable} value={qty} onPick={setQty}>
                  This offer has {f7(left, P.qtyDp)} {P.unit} left. You have {f7(bal.data)} TESTUSD{owned !== null && <> and {f7(owned, P.qtyDp)} {P.unit} of {P.noun}</>}.
                </AmountHelp>
                {owned !== null && !!q && q > owned && <p className="mt-2 text-sm text-mute">This is more {P.noun} than you own. The extra part protects nothing; it is a bet on a fall.</p>}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Stat label="You pay" value={typeof quote.data === "object" && quote.data ? f7(quote.data[0], 4) : "—"} sub="TESTUSD, once" />
                <Stat label="You can receive up to" value={q ? f7((q * maxPayoutPerUnit(selected.payoff)) / S7) : "—"} sub="TESTUSD, already locked" />
              </div>
              {typeof quote.data === "string" && <p className="mt-2 text-sm text-bad">{quote.data}</p>}
              <div className="mt-4 flex items-center gap-2">
                <Button onClick={w.canAct ? fill : w.connect} disabled={w.canAct ? !w.actor || selected.writer === w.actor || poor || tooMany || tx.busy || typeof quote.data !== "object" || !quote.data : w.connecting}>
                  {w.canAct ? "Buy this floor" : "Connect wallet"}
                </Button>
              </div>
              {tooMany && <p className="mt-2 text-sm text-warn">This offer has only {f7(left, P.qtyDp)} {P.unit} left.</p>}
              <div className="mt-3 space-y-2"><TopUp actor={w.actor} short={poor} onSent={bal.refresh} /></div>
              {bought && <p className="mt-2 text-sm text-mute">Bought. Any payout is sent to you a few minutes after the date. Follow it in <Link href="/portfolio" className="font-medium text-accent hover:underline">My gold</Link>.</p>}
              {selected.writer === w.actor && <p className="mt-2 text-sm text-mute">This is your own offer. Another account can buy it here.</p>}
              <TxStatus s={tx} />
              <Advanced title="Offer details">
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <Info k="Offer" v={`#${String(selected.id)} · ${payoffLabel(selected.payoff)}`} />
                  <Info k="Writer" v={<Addr a={selected.writer} />} />
                  <Info k="Collateral locked" v={`${f7(selected.collateral_total - selected.collateral_assigned)} TESTUSD`} />
                  <Info k="Settlement price" v={selected.oracle.feeds.map((f) => f.label).join(", ")} />
                  <Info k="Fallback" v="premium refund if no valid price" />
                  <Info k="Protocol fee" v={cfg.data ? `${cfg.data[3] / 100}% of premium` : "…"} />
                </div>
              </Advanced>
            </>
          )}
        </Card>
      </div>
      )}
    </>
  );
}

function Role({ href, active, title, text }: { href: string; active: boolean; title: string; text: string }) {
  return (
    <Link href={href} scroll={false} aria-current={active ? "page" : undefined} className={`rounded-xl border-2 bg-panel p-5 ${active ? "border-accent" : "border-transparent hover:border-line"}`}>
      <span className="block text-xl font-semibold text-fg">{title}</span>
      <span className="mt-1 block text-base text-mute">{text}</span>
    </Link>
  );
}

function coverLabel(p: PayoffNative) {
  return p[0] === "PutSpread" ? `Covers drops from $${fpx(p[1])} to $${fpx(p[2])}` : `Covers drops below $${fpx(p[1])}`;
}
/** How far below the floor a limited one reaches, in percent of the floor. */
const fallCovered = (p: PayoffNative) => (p[0] === "PutSpread" ? Number(((Number(p[1] - p[2]) / Number(p[1])) * 100).toFixed(1)) : 100);
const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const clock = (t: bigint | number) => new Date(Number(t) * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

function Info({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="min-w-0 border-t border-line pt-2">
      <div className="text-xs text-mute">{k}</div>
      <div className="mt-0.5">{v}</div>
    </div>
  );
}

/** Plain decimal string (no thousands separators) for an input field. */
const dec = (v: bigint) => fpx(v).replace(/,/g, "");

function WriteOffer({ product: P, refPrice, feeBps, mine, usd, onDone }: { product: Product; refPrice: bigint | null; feeBps: number; mine: Offer[]; usd: bigint | null; onDone: () => void }) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const date = useGuaranteeDate();
  const [mins, setMins] = useState(6);
  const [floor, setFloor] = useState("");
  const [qty, setQty] = useState("");
  const [prem, setPrem] = useState("");
  const [cover, setCover] = useState(""); // percent of the floor; "" covers the whole fall
  // Starting values around the live price: a floor 5% below it (at it for demo gold, whose price swings within minutes), a fee of 0.5%, about $200 worth.
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (!refPrice || seeded) return;
    setSeeded(true);
    setFloor(dec((refPrice * (P.fixture ? 100n : 95n)) / 100n));
    setPrem(dec((refPrice * 5n) / 1000n));
    setQty(String(Number((2_000_000_000 / Number(refPrice)).toPrecision(1))));
  }, [refPrice, seeded, P.fixture]);

  const [k, q, p] = [safeP7(floor), safeP7(qty), safeP7(prem)];
  // the seller owes nothing more once the price is this low; 0 for the whole fall, null while the percentage makes no sense
  const pct = /^\d{1,2}([.,]\d)?$/.test(cover.trim()) ? Math.round(Number(cover.trim().replace(",", ".")) * 10) : 0;
  const low = !k ? null : cover.trim() === "" ? 0n : pct >= 10 ? (k * BigInt(1_000 - pct)) / 1_000n : null;
  const terms = useMemo(() => {
    if (!k || !q || !p || low === null || k <= 0n || q <= 0n || p <= 0n) return null;
    const locked = (q * (k - low) + S7 - 1n) / S7;
    const earn = (((q * p) / S7) * BigInt(10_000 - feeBps)) / 10_000n;
    // a tenth of the floor below it, or half of what a limited floor covers
    const part = low > 0n ? (k - low) / 2n : k / 10n;
    return { locked, earn, partAt: k - part, afterPart: earn - (q * part + S7 - 1n) / S7 };
  }, [k, q, p, low, feeBps]);
  // the most one offer can lock: the balance, the registry's cap, and a smart account's own spending limits
  const dollars = useDollarRoom(usd);
  const limit = dollars.limit === null ? MAX_COLLATERAL : least(MAX_COLLATERAL, dollars.limit);
  const room = usd === null ? null : least(usd, limit);
  const most = room !== null && k && low !== null && k > low ? (room * S7) / (k - low) : null;
  const tooMuch = !!terms && terms.locked > limit;
  const poor = !!terms && usd !== null && usd < terms.locked;
  const above = !!k && !!refPrice && k > refPrice;
  const net = (v: bigint) => (v < 0n ? `−$${f7(-v)}` : `+$${f7(v)}`);

  async function create() {
    if (!terms || !k || !q || !p || low === null || !w.actor || !(P.fixture || date.expiry)) return;
    // the simulated price has a record every 30 seconds
    const expiry = BigInt(P.fixture ? Math.ceil((Date.now() / 1000 + mins * 60) / 30) * 30 : date.expiry!);
    const r = await tx.run((st) =>
      act(D.options_market, "create_offer", [addr(w.actor!), sym(P.id), low > 0n ? enumVal("PutSpread", i128(k), i128(low)) : enumVal("Put", i128(k)), i128(q), i128(p), u64(expiry), u64(expiry - 60n), none()], st),
    );
    if (r) onDone();
  }
  const cancel = (id: bigint) => tx.run((st) => act(D.options_market, "cancel_offer", [addr(w.actor!), u64(id)], st)).then(onDone);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="Your offer">
          <div className="space-y-5">
            <Field label={`You pay the buyer if ${P.noun} is below ($ per ${P.unit})`} hint={refPrice ? `Now $${fpx(refPrice)}. A higher floor earns more and is riskier.` : undefined}>
              <Input inputMode="decimal" value={floor} onChange={(e) => setFloor(e.target.value)} />
            </Field>
            {above && <p className="text-sm text-warn">This floor is above the price now: you would already owe the difference.</p>}
            <Question label="How much of a fall do you cover?" note="sets what you lock and can lose">
              <div className="flex flex-wrap items-center gap-2">
                <Chip onClick={() => setCover("")} active={cover === ""}>All of it</Chip>
                {["5", "10", "20"].map((c) => <Chip key={c} onClick={() => setCover(c)} active={cover === c}>First {c}%</Chip>)}
                <span className="flex w-28 items-center gap-1.5"><Input inputMode="decimal" aria-label="Your own percentage" placeholder="other" value={cover} onChange={(e) => setCover(e.target.value)} />%</span>
              </div>
              <p className={`mt-2 text-sm ${low === null && k ? "text-bad" : "text-mute"}`}>
                {low === null ? k ? "Choose from 1% to 99%." : "Enter the floor first."
                  : low > 0n ? `You pay for the fall from $${fpx(k!)} to $${fpx(low)}. Below that the buyer carries the rest, so expect to earn a lower fee.`
                    : "You pay for the whole fall, however deep. It needs the most money and earns the highest fee."}
              </p>
            </Question>
            <div>
              <Field label={`How much ${P.noun} do you cover? (${P.unit})`}>
                <Input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
              </Field>
              <AmountHelp room={most} dp={P.qtyDp} value={qty} onPick={setQty}>
                You have {f7(usd)} TESTUSD. {room !== null && usd !== null && room < usd && <>One offer can lock ${f7(room)} of it. </>}That covers up to <strong>{f7(most, P.qtyDp)} {P.unit}</strong> at this floor.
              </AmountHelp>
              <p className="mt-2 text-sm text-mute">You do not buy {P.noun} here: your TESTUSD is locked as the payout for this amount. Buyers can take a part of it.</p>
            </div>
            <Field label={`The fee you ask ($ per ${P.unit})`} hint={terms && q && p ? `$${f7((q * p) / S7)} for all of it. The buyer pays it once, when they buy.` : undefined}>
              <Input inputMode="decimal" value={prem} onChange={(e) => setPrem(e.target.value)} />
            </Field>
            {P.fixture ? (
              <Question label="Until when?" note="only the price at that moment counts">
                <div className="flex flex-wrap gap-2">
                  {[6, 8, 15].map((m) => <Chip key={m} onClick={() => setMins(m)} active={mins === m}>{m} minutes</Chip>)}
                </div>
                <p className="mt-2 text-sm text-mute">Buyers have until a minute before. The simulated price makes one full wave every 10 minutes.</p>
              </Question>
            ) : <DatePicker d={date} any shown={null} note="only the price on this day counts" shortest />}
          </div>
        </Card>
        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">If all of it is sold</h2>
          <ul className="mt-2 divide-y divide-paper/15">
            <Outcome when="You lock now" what={terms ? `$${f7(terms.locked)}` : "—"} note={low ? "test dollars; the most you can pay" : "test dollars; the full payout"} bad />
            <Outcome when={`${P.name} is at or above $${k ? fpx(k) : "—"}`} what={terms ? net(terms.earn) : "—"} note={`you keep the fee, after our ${feeBps / 100}%`} />
            <Outcome when={low ? `It is at $${terms ? fpx(terms.partAt) : "—"}` : "It is 10% below the floor"} what={terms ? net(terms.afterPart) : "—"} note="you pay the difference" bad />
            <Outcome when={low ? `It is at $${fpx(low)} or lower` : "It falls to zero"} what={terms ? net(terms.earn - terms.locked) : "—"} note="the most you can lose" bad />
          </ul>
          <div className="mt-4">
            <Button onClick={w.canAct ? create : w.connect} disabled={w.canAct ? !w.actor || !terms || !(P.fixture || date.expiry) || tooMuch || poor || tx.busy : w.connecting}>
              {w.canAct ? `Lock $${terms ? f7(terms.locked) : "—"} and publish` : "Connect wallet"}
            </Button>
          </div>
          {tooMuch && <p className="mt-3 text-sm">You can lock at most ${f7(limit)} in one offer now. Cover less {P.noun}.</p>}
          <p className="mt-4 text-sm text-slab-mute">
            The contract holds the money, not SIDERIQ. It can only go to the buyer or back to you. You can take back the unsold part at any time; a sold part stays until its date.
          </p>
        </section>
      </div>
      <TopUp actor={w.actor} short={poor && !tooMuch} onSent={onDone} />
      <TxStatus s={tx} />
      {mine.length > 0 && (
        <Card title={`Your ${P.noun} offers on sale`}>
          <ul className="-my-3 divide-y divide-line">
            {mine.map((o) => (
              <li key={String(o.id)} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span>
                  <span className="block text-fg">{coverLabel(o.payoff)}, {P.fixture ? clock(o.expiry) : day(o.expiry)}</span>
                  <span className="block text-sm text-mute">
                    {f7(o.qty_filled, P.qtyDp)} of {f7(o.qty_total, P.qtyDp)} {P.unit} sold · ${fpx(o.premium_per_unit)} per {P.unit}
                  </span>
                </span>
                <Button kind="ghost" onClick={() => cancel(o.id)} disabled={tx.busy}>Take back the unsold part</Button>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-mute">Another account can buy these under <Link href="/options" className="font-medium text-accent hover:underline">Buy a floor</Link>.</p>
        </Card>
      )}
    </div>
  );
}
