"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, TxStatus, useAsync, useTx } from "./ui";
import { AmountHelp, least, useDollarRoom } from "./AmountHelp";
import { Chip, Outcome, Question } from "./Choices";
import { DatePicker } from "./DatePicker";
import { TopUp } from "./TopUp";
import { useAct } from "@/lib/act";
import { D } from "@/lib/config";
import { DEFAULT_WITHDRAW_LIMITS, evmSpendLimit, policyAllows, policyWithRecipient } from "@/lib/evmAccount";
import { S7, f7, fpx, rel, safeP7 } from "@/lib/format";
import { GAIN_CALLS, MAX_SHARE_BPS, allDeals, coveredPct, fullGainAt, resultAt, type Deal, type GainTerms } from "@/lib/gains";
import { accountStatus, addTrustlines, missingTrust } from "@/lib/onboard";
import type { Product } from "@/lib/products";
import { MAX_COLLATERAL, askDemoFloor, useGuaranteeDate } from "@/lib/quotes";
import { addr, i128, struct, sym, u32, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

const dec = (v: bigint) => fpx(v).replace(/,/g, "");
const net = (v: bigint) => (v < 0n ? `−$${f7(-v)}` : v > 0n ? `+$${f7(v)}` : "$0");
const when = (t: bigint, short: boolean) =>
  new Date(Number(t) * 1000).toLocaleString("en-US", short ? { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false } : { month: "short", day: "numeric", year: "numeric" });

/** Before the first shared gain: the account's own policy, or a wallet's trustlines, must allow both assets to move. */
function usePrepare(P: Product) {
  const w = useWallet();
  const act = useAct();
  return async (who: string, paysAsset: boolean, st: (m: string) => void) => {
    if (w.actAs !== "wallet") {
      const [calls, lim] = await Promise.all([policyAllows(who, D.gain_share, GAIN_CALLS), paysAsset ? evmSpendLimit(who, P.token) : null]);
      const base = DEFAULT_WITHDRAW_LIMITS[P.id];
      const add = paysAsset && !lim && base ? { token: P.token, ...base } : undefined;
      if (!calls || add) await act(who, "set_policy", [await policyWithRecipient(who, D.gain_share, add, GAIN_CALLS)], (m) => st("Allow shared gains on your account: " + m));
    } else if (w.address) {
      const need = missingTrust(await accountStatus(w.address), true).filter((a) => a.getCode() === P.id || a.getCode() === "TESTUSD");
      if (need.length) await addTrustlines(w.address, w.sign, need, (m) => st(`Allow ${need.map((a) => a.getCode()).join(" and ")} on your account: ` + m));
    }
  };
}

export function GainShare({ product: P, refPrice, usd, owned, onDone }: { product: Product; refPrice: bigint | null; usd: bigint | null; owned: bigint | null; onDone: () => void }) {
  const [side, setSide] = useState<"own" | "cover">("own");
  const deals = useAsync(allDeals, [], 20_000);
  const refresh = () => { deals.refresh(); onDone(); };
  return (
    <>
      <div role="group" aria-label="Which side are you on?" className="mb-4 flex flex-wrap items-center gap-2">
        <Chip onClick={() => setSide("own")} active={side === "own"}>I own {P.noun} and want it covered</Chip>
        <Chip onClick={() => setSide("cover")} active={side === "cover"}>I have dollars and cover somebody</Chip>
      </div>
      {side === "own"
        ? <Accept product={P} deals={deals.data} error={deals.error} owned={owned} spot={refPrice} refresh={deals.refresh} onDone={refresh} />
        : <Create product={P} deals={deals.data} refPrice={refPrice} usd={usd} onDone={refresh} />}
    </>
  );
}

/** The owner's side: choose one offer, see what can happen, lock the asset. */
function Accept({ product: P, deals, error, owned, spot, refresh, onDone }: { product: Product; deals: Deal[] | null; error: string | null; owned: bigint | null; spot: bigint | null; refresh: () => Promise<void> | void; onDone: () => void }) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepare(P);
  const [sel, setSel] = useState<bigint | null>(null);
  const [taken, setTaken] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? { lim: await evmSpendLimit(w.actor, P.token) } : null), [w.actAs, w.actor, P.token, owned], 30_000);
  const now = Date.now() / 1000;
  const open = (deals ?? []).toReversed().filter((d) => d.status[0] === "Open" && d.terms.instrument === P.id && Number(d.terms.valid_until) > now);
  const d = open.find((x) => x.id === sel) ?? open[0] ?? null;
  const t = d?.terms;
  const base = DEFAULT_WITHDRAW_LIMITS[P.id];
  const lim = cap.data ? cap.data.lim ? least(cap.data.lim.perTx, cap.data.lim.perDay - cap.data.lim.spentToday) : base ? least(base.perTx, base.perDay) : null : null;
  const problem = !d || !t || !w.actor ? null
    : d.seller === w.actor ? "This is your own offer. Another account can accept it here."
      : owned !== null && owned < t.qty ? `You have ${f7(owned, P.qtyDp)} ${P.unit}. This offer is for exactly ${f7(t.qty, P.qtyDp)} ${P.unit}.`
        : lim !== null && lim < t.qty ? `Your account can move at most ${f7(lim, P.qtyDp)} ${P.unit} of ${P.noun} now.` : null;

  async function ask() {
    setAsking("…");
    try {
      setSel(await askDemoFloor(true));
      await refresh();
      setAsking(null);
    } catch (e) {
      setAsking((e as Error).message);
    }
  }
  async function accept() {
    if (!d || !w.actor || problem) return;
    const who = w.actor;
    const r = await tx.run(async (st) => {
      await prepare(who, true, st);
      return act(D.gain_share, "accept", [addr(who), u64(d.id)], st);
    });
    if (r) {
      setTaken(true);
      onDone();
    }
  }
  const top = t ? fullGainAt(t) : null;
  const up = t ? (t.gain_from * 11n) / 10n : 0n;

  return (
    <div className="grid gap-4 lg:grid-cols-5 lg:items-start">
      <Card title="Sellers who cover you without a fee" right={<Button kind="ghost" onClick={() => refresh()}>Refresh</Button>} className="lg:col-span-3">
        {error && <p className="text-sm text-bad">{error}</p>}
        {open.length === 0 ? (
          <Empty>{deals ? `Nobody offers this for ${P.noun} right now.${P.fixture ? " Ask our demo bot, or publish an offer from another account." : ""}` : error ? "The offers could not be loaded." : "Loading offers…"}</Empty>
        ) : (
          <table>
            <thead><tr><th>Covers a fall</th><th>Seller</th><th className="num">For ({P.unit})</th><th className="num">Seller&apos;s part of a rise</th><th className="num">At most</th><th>Until</th></tr></thead>
            <tbody>
              {open.map((x) => (
                <tr key={String(x.id)} onClick={() => setSel(x.id)} className={`cursor-pointer ${d?.id === x.id ? "bg-accent/5" : "hover:bg-accent/5"}`}>
                  <td>below ${fpx(x.terms.floor)} {x.terms.low > 0n && <Badge tone="warn">first {coveredPct(x.terms)}% only</Badge>}</td>
                  <td>{x.seller === w.actor ? <Badge tone="ok">you</Badge> : x.seller === D.demo_writer ? <span className="text-mute">demo bot</span> : <Addr a={x.seller} n={4} />}</td>
                  <td className="num">{f7(x.terms.qty, P.qtyDp)}</td>
                  <td className="num">{x.terms.share_bps / 100}% above ${fpx(x.terms.gain_from)}</td>
                  <td className="num">${f7(x.terms.max_gain)}</td>
                  <td className="text-xs">{when(x.terms.expiry, !!P.fixture)} <span className="text-mute">({rel(x.terms.expiry)})</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {P.fixture && deals && !open.some((x) => x.seller !== w.actor) && (
          <div className="mt-4">
            <Button onClick={ask} disabled={asking === "…"}>{asking === "…" ? "Opening an offer…" : "Get a 7-minute offer from the demo bot"}</Button>
            <p className="mt-2 text-sm text-mute">It covers 0.05 oz. The simulated price is a fixed 10-minute wave: ask in the first two minutes of a wave (20:00, 20:10, 20:20…) to see a fall covered, four to eight minutes in to see a gain shared.</p>
            {asking && asking !== "…" && <p className="mt-2 text-sm text-bad">{asking}</p>}
          </div>
        )}
      </Card>
      {d && t ? (
        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper lg:col-span-2">
          <h2 className="text-lg font-semibold">What this offer does to your {f7(t.qty, P.qtyDp)} {P.unit}</h2>
          <ul className="mt-2 divide-y divide-paper/15">
            <Outcome when="You pay now" what="$0" note={`your ${P.noun} is locked until ${when(t.expiry, !!P.fixture)}`} />
            {t.floor < t.gain_from && <Outcome when={`It ends from $${fpx(t.floor)} to $${fpx(t.gain_from)}`} what="$0" note={`nobody pays; your ${P.noun} comes back`} />}
            <Outcome when={t.low > 0n ? `${P.name} falls to $${fpx(t.low)}` : `${P.name} falls to $${fpx((t.floor * 9n) / 10n)}`} what={`+$${f7(resultAt(t, t.low > 0n ? t.low : (t.floor * 9n) / 10n).toOwner)}`} note={`paid to you, your ${P.noun} comes back`} />
            {t.low > 0n && <Outcome when="It falls even lower" what="Your loss" note={`nothing more is paid below $${fpx(t.low)}`} bad />}
            <Outcome when={`It rises 10%, to $${fpx(up)}`} what={`−$${f7(resultAt(t, up).toSeller)}`} note={`the seller's part of your $${f7((t.qty * (up - t.gain_from)) / S7)} gain`} bad />
            {top && <Outcome when={`It rises above $${fpx(top)}`} what={`−$${f7(t.max_gain)}`} note="the seller never gets more; the rest is yours" bad />}
          </ul>
          <div className="mt-4">
            <Button onClick={w.canAct ? accept : w.connect} disabled={w.canAct ? !w.actor || !!problem || tx.busy || (taken && !sel) : w.connecting}>
              {w.canAct ? `Lock ${f7(t.qty, P.qtyDp)} ${P.unit} and accept` : "Connect wallet"}
            </Button>
          </div>
          {problem && <p className="mt-3 text-sm">{problem}{owned !== null && owned < t.qty && d.seller !== w.actor && <> <Link href="/protected" className="font-semibold underline">Buy {P.noun}</Link></>}</p>}
          <p className="mt-4 text-sm text-slab-mute">
            Only the price on the date counts. Until then you cannot sell this {P.noun}. The seller&apos;s ${f7(d.locked)} is already locked, and the contract holds both sides, not SIDERIQ. If there is no valid price that day, both get back what they locked.
          </p>
        </section>
      ) : null}
      <div className="lg:col-span-5">
        {taken && <p className="text-sm text-mute">Accepted. You are both paid a few minutes after the date. Follow it in <Link href="/portfolio" className="font-medium text-accent hover:underline">My gold</Link>.</p>}
        <TxStatus s={tx} />
        {d && (
          <Advanced title="Offer details">
            <p className="text-sm text-mute">
              Offer #{String(d.id)} by <Addr a={d.seller} />. Settlement price: {d.oracle.feeds.map((f) => f.label).join(", ")}. The seller&apos;s part of a rise is paid in {P.id} at the settlement price. {spot ? `Price now: $${fpx(spot)}.` : ""} SIDERIQ takes no fee.
            </p>
          </Advanced>
        )}
      </div>
    </div>
  );
}

/** The seller's side: how much to risk, which part of a rise to ask, and the most to earn. */
function Create({ product: P, deals, refPrice, usd, onDone }: { product: Product; deals: Deal[] | null; refPrice: bigint | null; usd: bigint | null; onDone: () => void }) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const prepare = usePrepare(P);
  const date = useGuaranteeDate();
  const [mins, setMins] = useState(6);
  const [start, setStart] = useState(""); // the seller shares a rise above this price
  const [gap, setGap] = useState(P.fixture ? "0" : "5"); // and pays for a fall that goes this many percent below it
  const [qty, setQty] = useState("");
  const [cover, setCover] = useState("10"); // percent of the floor; "" covers the whole fall below it
  const [share, setShare] = useState("20"); // percent of a rise
  const [times, setTimes] = useState<number | null>(2); // most to earn, as a multiple of what is locked; null: `cap`
  const [cap, setCap] = useState("");
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (!refPrice || seeded) return;
    setSeeded(true);
    setStart(dec(refPrice));
    setQty(String(Number((2_000_000_000 / Number(refPrice)).toPrecision(1)))); // about $200 worth
  }, [refPrice, seeded]);

  const tenths = (s: string) => (/^\d{1,2}([.,]\d)?$/.test(s.trim()) ? Math.round(Number(s.trim().replace(",", ".")) * 10) : null);
  const [g, q] = [safeP7(start), safeP7(qty)];
  const drop = gap.trim() === "" ? null : tenths(gap);
  const k = !g || drop === null ? null : (g * BigInt(1_000 - drop)) / 1_000n;
  const cut = cover.trim() === "" ? 1_000 : tenths(cover);
  const low = !k || cut === null || cut < 10 ? null : cut === 1_000 ? 0n : (k * BigInt(1_000 - cut)) / 1_000n;
  const part = tenths(share);
  const bps = part !== null && part >= 10 && part * 10 <= MAX_SHARE_BPS ? part * 10 : null;
  const locked = k && q && low !== null && k > 0n && q > 0n ? (q * (k - low) + S7 - 1n) / S7 : null;
  const most = times === null ? safeP7(cap) : locked === null ? null : locked * BigInt(times);
  const t = useMemo<Omit<GainTerms, "instrument" | "expiry" | "valid_until"> | null>(
    () => (g && k && q && locked && low !== null && bps && most ? { qty: q, floor: k, low, gain_from: g, share_bps: bps, max_gain: most } : null),
    [g, k, q, low, bps, most, locked],
  );
  const dollars = useDollarRoom(usd);
  const limit = dollars.limit === null ? MAX_COLLATERAL : least(MAX_COLLATERAL, dollars.limit);
  const room = usd === null ? null : least(usd, limit);
  const mostQty = room !== null && k && low !== null && k > low ? (room * S7) / (k - low) : null;
  const tooMuch = !!locked && locked > limit;
  const poor = !!locked && usd !== null && usd < locked;
  const top = t && fullGainAt(t);
  const up = g ? (g * 11n) / 10n : 0n;
  const now = Date.now() / 1000;
  const mine = (deals ?? []).filter((d) => d.seller === w.actor && d.status[0] === "Open" && d.terms.instrument === P.id).reverse();

  async function create() {
    if (!t || !w.actor || !(P.fixture || date.expiry)) return;
    const who = w.actor;
    const r = await tx.run(async (st) => {
      await prepare(who, false, st);
      // the simulated price has a record every 30 seconds
      const expiry = P.fixture ? Math.ceil((Date.now() / 1000 + mins * 60) / 30) * 30 : date.expiry!;
      return act(D.gain_share, "create", [addr(who), struct({
        instrument: sym(P.id), qty: i128(t.qty), floor: i128(t.floor), low: i128(t.low), gain_from: i128(t.gain_from), share_bps: u32(t.share_bps), max_gain: i128(t.max_gain),
        expiry: u64(expiry), valid_until: u64(expiry - 60),
      })], st);
    });
    if (r) onDone();
  }
  const cancel = (id: bigint) => tx.run((st) => act(D.gain_share, "cancel", [addr(w.actor!), u64(id)], st)).then(onDone);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="Your offer">
          <div className="space-y-5">
            <Field label={`You share a rise above ($ per ${P.unit})`} hint={refPrice ? `Now $${fpx(refPrice)}.` : undefined}>
              <Input inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
            <Question label="Where does your cover begin?" note="the owner carries the fall before it">
              <div className="flex flex-wrap items-center gap-2">
                {["0", "2", "5", "10"].map((c) => <Chip key={c} onClick={() => setGap(c)} active={gap === c}>{c === "0" ? "At that price" : `${c}% below`}</Chip>)}
                <span className="flex w-28 items-center gap-1.5"><Input inputMode="decimal" aria-label="Your own distance" placeholder="other" value={gap} onChange={(e) => setGap(e.target.value)} />%</span>
              </div>
              <p className={`mt-2 text-sm ${k === null && g ? "text-bad" : "text-mute"}`}>
                {k === null ? g ? "Choose from 0% to 99%." : "Enter the price first." : <>You pay if {P.noun} is below ${fpx(k)}. Cover that begins at today&apos;s price is worth much more than a small part of a rise: begin lower, or ask for a larger part.</>}
              </p>
            </Question>
            {!!k && !!refPrice && k > refPrice && <p className="text-sm text-warn">Your cover begins above the price now: you would already owe the difference.</p>}
            <Question label="How much of a fall do you cover?" note="sets what you lock and can lose">
              <div className="flex flex-wrap items-center gap-2">
                {["5", "10", "20"].map((c) => <Chip key={c} onClick={() => setCover(c)} active={cover === c}>First {c}%</Chip>)}
                <Chip onClick={() => setCover("")} active={cover === ""}>All of it</Chip>
                <span className="flex w-28 items-center gap-1.5"><Input inputMode="decimal" aria-label="Your own cover percentage" placeholder="other" value={cover} onChange={(e) => setCover(e.target.value)} />%</span>
              </div>
              {low === null && !!k && <p className="mt-2 text-sm text-bad">Choose from 1% to 99%.</p>}
              {!!low && <p className="mt-2 text-sm text-mute">You pay for the fall from ${fpx(k!)} to ${fpx(low)}. Below that the owner carries the rest.</p>}
            </Question>
            <Question label="Which part of a rise do you get?" note="instead of a fee">
              <div className="flex flex-wrap items-center gap-2">
                {["10", "20", "30", "50"].map((c) => <Chip key={c} onClick={() => setShare(c)} active={share === c}>{c}%</Chip>)}
                <span className="flex w-28 items-center gap-1.5"><Input inputMode="decimal" aria-label="Your own part of a rise" placeholder="other" value={share} onChange={(e) => setShare(e.target.value)} />%</span>
              </div>
              <p className={`mt-2 text-sm ${bps === null ? "text-bad" : "text-mute"}`}>{bps === null ? "Choose from 1% to 50%: the owner keeps at least half." : "A smaller part makes your offer more attractive."}</p>
            </Question>
            <Question label="The most you can earn" note="you choose; the rest of the rise is the owner's">
              <div className="flex flex-wrap items-center gap-2">
                {[1, 2, 3].map((n) => <Chip key={n} onClick={() => setTimes(n)} active={times === n}>{n}× what you lock</Chip>)}
                <span className="flex w-36 items-center gap-1.5">$<Input inputMode="decimal" aria-label="Your own maximum in dollars" placeholder="other" value={times === null ? cap : ""} onChange={(e) => { setTimes(null); setCap(e.target.value); }} /></span>
              </div>
              {!!most && !!top && <p className="mt-2 text-sm text-mute">At most ${f7(most)}, reached when {P.noun} is at ${fpx(top)}.</p>}
              {times === null && !most && <p className="mt-2 text-sm text-bad">Enter an amount in dollars.</p>}
            </Question>
            <div>
              <Field label={`How much ${P.noun} do you cover? (${P.unit})`}>
                <Input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
              </Field>
              <AmountHelp room={mostQty} dp={P.qtyDp} value={qty} onPick={setQty}>
                You have {f7(usd)} TESTUSD. That covers up to <strong>{f7(mostQty, P.qtyDp)} {P.unit}</strong> on these terms.
              </AmountHelp>
              <p className="mt-2 text-sm text-mute">You do not need {P.noun}, only the dollars for the most you can lose. One owner accepts all of it.</p>
            </div>
            {P.fixture ? (
              <Question label="Until when?" note="only the price at that moment counts">
                <div className="flex flex-wrap gap-2">
                  {[6, 8, 15].map((m) => <Chip key={m} onClick={() => setMins(m)} active={mins === m}>{m} minutes</Chip>)}
                </div>
                <p className="mt-2 text-sm text-mute">An owner has until a minute before. The simulated price makes one full wave every 10 minutes.</p>
              </Question>
            ) : <DatePicker d={date} any shown={null} note="only the price on this day counts" shortest />}
          </div>
        </Card>
        <section aria-label="What can happen" className="rounded-xl bg-slab p-6 text-paper">
          <h2 className="text-lg font-semibold">If an owner accepts</h2>
          <ul className="mt-2 divide-y divide-paper/15">
            <Outcome when="You lock now" what={locked ? `$${f7(locked)}` : "—"} note="test dollars; the most you can lose" bad />
            <Outcome when={low === 0n ? "It falls to zero" : `It falls to $${low ? fpx(low) : "—"} or lower`} what={locked ? net(-locked) : "—"} note="the most you can lose" bad />
            <Outcome when={k && g && k < g ? `It ends from $${fpx(k)} to $${fpx(g)}` : "The price does not change"} what="$0" note="you get everything back and earn nothing" bad />
            <Outcome when={`It rises 10%, to $${k ? fpx(up) : "—"}`} what={t ? net(resultAt(t, up).toSeller) : "—"} note={`your ${share || "—"}% of the rise above $${g ? fpx(g) : "—"}`} />
            <Outcome when={`It rises above $${top ? fpx(top) : "—"}`} what={t ? net(t.max_gain) : "—"} note="the most you can earn" />
          </ul>
          <div className="mt-4">
            <Button onClick={w.canAct ? create : w.connect} disabled={w.canAct ? !w.actor || !t || !(P.fixture || date.expiry) || tooMuch || poor || tx.busy : w.connecting}>
              {w.canAct ? `Lock $${locked ? f7(locked) : "—"} and publish` : "Connect wallet"}
            </Button>
          </div>
          {tooMuch && <p className="mt-3 text-sm">You can lock at most ${f7(limit)} in one offer now. Cover less {P.noun}.</p>}
          <p className="mt-4 text-sm text-slab-mute">
            Your gain is paid in {P.id} at the price of that day. The contract holds the money, not SIDERIQ. You can take the offer back until somebody accepts it; after that it stays until its date.
          </p>
        </section>
      </div>
      <TopUp actor={w.actor} short={poor && !tooMuch} onSent={onDone} />
      <TxStatus s={tx} />
      {mine.length > 0 && (
        <Card title={`Your ${P.noun} offers`}>
          <ul className="-my-3 divide-y divide-line">
            {mine.map((d) => (
              <li key={String(d.id)} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span>
                  <span className="block text-fg">{f7(d.terms.qty, P.qtyDp)} {P.unit} covered below ${fpx(d.terms.floor)}, {d.terms.share_bps / 100}% of a rise above ${fpx(d.terms.gain_from)}, {when(d.terms.expiry, !!P.fixture)}</span>
                  <span className="block text-sm text-mute">{Number(d.terms.valid_until) > now ? "Waiting for an owner" : "Nobody accepted it in time"} · ${f7(d.locked)} locked</span>
                </span>
                <Button kind="ghost" onClick={() => cancel(d.id)} disabled={tx.busy}>Take it back</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
