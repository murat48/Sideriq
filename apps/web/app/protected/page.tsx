"use client";
import Link from "next/link";
import { useState } from "react";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, PriceGap, Select, TxLink, TxStatus, useAsync, useTx } from "@/components/ui";
import { AccountChoice } from "@/components/AccountChoice";
import { Chip, Choice, Line, Question } from "@/components/Choices";
import { DatePicker } from "@/components/DatePicker";
import { PayoffChart } from "@/components/PayoffChart";
import { ValuePanel } from "@/components/ValuePanel";
import { limitMinOut } from "@/lib/autosell";
import { D, VENUES } from "@/lib/config";
import { f7, fpx, safeP7 } from "@/lib/format";
import { DEFAULT_LEVEL, LEVEL_NAMES, atLeast, planSwap, premiumOf, worthText } from "@/lib/guarantee";
import { secureOffer, useGuaranteeDate, useQuotes } from "@/lib/quotes";
import { allOffers, spotPrice } from "@/lib/protocol";
import { addr, balance, enumVal, i128, none, struct, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { ProductPicker, useProduct } from "@/lib/products";
import { useAct } from "@/lib/act";
import { requestTestUsd } from "@/lib/onboard";
import { EVM_ACCOUNTS_ENABLED, evmSpendLimit } from "@/lib/evmAccount";
import { useEvmWallet } from "@/lib/evm";

const S7 = 10_000_000n;
const AUTO = "auto";
const NONE = -1; // no guaranteed price
const usd = (v: bigint, dp = 2) => `${f7(v, dp)} TESTUSD`;
const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
type Result = { hash: string; got: bigint; paid: bigint; floor: bigint | null; until: string; strike: bigint; target: bigint | null; targetError: string | null };

/**
 * Buy: how much, the least it should be worth on a date, and (optionally) a price to sell at.
 *
 * With a guaranteed price this is one Stellar transaction (`protected_buy`): it buys the RWA
 * on the spot venue (limit + min-out enforced) and a fully collateralized put for the
 * same quantity, or reverts. Without one it is an engine Buy order (escrow, then
 * execute: two signatures). A sell target adds one limit Sell order for what was bought.
 *
 * The guaranteed worth is the worst case at expiry: it counts only the least quantity the swap
 * may deliver, so fees and slippage are inside it.
 */
export default function Buy() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const ev = useEvmWallet();
  const { product: P } = useProduct();
  const Q = (v: bigint) => `${f7(v, P.qtyDp)} ${P.id}`;
  // The TEST AMM is a single TESTUSD/TGOLD pool; Soroswap and Aquarius serve every product.
  const venues = VENUES.filter((v) => P.id === "TGOLD" || v.key !== "test_amm");
  const [spend, setSpend] = useState("1000");
  const [level, setLevel] = useState<number>(DEFAULT_LEVEL);
  const until = useGuaranteeDate();
  const [target, setTarget] = useState("");
  const [venue, setVenue] = useState<string>(AUTO);
  const [slip, setSlip] = useState("0.5");
  const [done, setDone] = useState<Result | null>(null);

  const offers = useAsync(allOffers, [], 30_000);
  const bal = useAsync(async () => (w.actor ? balance(D.testusd, w.actor) : null), [w.actor], 20_000);
  const ref = useAsync(() => spotPrice(P.id).then((r) => ({ id: P.id, price: r.price })).catch(() => null), [P.id], 30_000);
  const spotPx = ref.data?.id === P.id ? ref.data.price : null;

  const amt = safeP7(spend);
  const plan = useAsync(async () => {
    if (!amt || amt <= 0n) return null;
    const bps = BigInt(Math.min(5000, Math.max(0, Math.round(Number(slip) * 100) || 0)));
    return { id: P.id, amt, ...(await planSwap(P, venues, amt, bps, venue === AUTO ? undefined : venue)) };
  }, [spend, slip, venue, P.id], 30_000);
  const p = plan.data && plan.data.id === P.id && plan.data.amt === amt ? plan.data : null;
  const bought = !!p && p.out > 0n && p.minOut > 0n;

  const quotes = useQuotes({ product: P.id, expiry: until.expiry, offers: offers.data, spot: spotPx, need: p?.minOut ?? 0n });
  const { levels } = quotes;
  const offer = level === NONE ? null : levels[level];
  const spot = level === NONE;
  const premium = offer && bought ? premiumOf(offer, p.minOut) : 0n;
  // Any fill that meets min-out also meets this limit, so it never adds its own failure mode.
  const lim = bought ? (amt! * S7 + p.minOut - 1n) / p.minOut : null;
  const price = bought ? (amt! * S7) / p.out : null;
  const total = bought ? amt! + premium : null;
  const short = total != null && bal.data != null && bal.data < total;

  const goal = target.trim() ? safeP7(target) : null;
  const goalBad = target.trim() !== "" && (!goal || goal <= 0n || (spotPx !== null && goal <= spotPx));
  // MetaMask-controlled and ML-DSA accounts have spending caps (account policy); check them before asking for a signature.
  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? evmSpendLimit(w.actor, D.testusd) : null), [w.actAs, w.actor, done?.hash], 30_000);
  const capMsg =
    cap.data && total != null
      ? total > cap.data.perTx
        ? `Your account can spend at most ${f7(cap.data.perTx)} TESTUSD per transaction. Lower the amount.`
        : cap.data.spentToday + total > cap.data.perDay
          ? `Your account's daily limit is ${f7(cap.data.perDay)} TESTUSD; ${f7(cap.data.spentToday)} is already used today.`
          : null
      : null;
  const [drip, setDrip] = useState<{ busy: boolean; msg?: string; err?: boolean }>({ busy: false });
  async function getUsd() {
    if (!w.actor) return;
    setDrip({ busy: true });
    try {
      await requestTestUsd(w.actor);
      setDrip({ busy: false, msg: "5,000 TESTUSD sent to your Stellar account." });
      bal.refresh();
    } catch (e) {
      setDrip({ busy: false, msg: (e as Error).message, err: true });
    }
  }

  async function go() {
    if (!bought || !lim || !w.actor || (!spot && !offer) || goalBad) return;
    const me = addr(w.actor);
    const deadline = () => u64(BigInt(Math.floor(Date.now() / 1000) + 600));
    let targetError: string | null = null;
    const r = await tx.run(async (st) => {
      let res;
      if (spot) {
        const kind = enumVal("Buy", i128(amt!), i128(lim), i128(p.minOut));
        const created = await act(D.order_engine, "create_order", [me, me, sym(P.id), kind, deadline()], (m) => st("Escrow: " + m));
        res = await act(D.order_engine, "execute", [u64(BigInt(created.value as bigint)), addr(p.chosen.v.adapter), none()], (m) => st("Buy: " + m), false);
      } else {
        const offerId = await secureOffer(P.id, offer!, p.minOut, w.actor, st);
        const terms = struct({
          spot_amount_in: i128(amt!),
          min_qty_out: i128(p.minOut),
          limit_price: i128(lim),
          payoff: enumVal("Put", i128(offer!.payoff[1])),
          protect_qty: i128(p.minOut),
          max_premium: i128(premium),
          expiry_min: u64(offer!.expiry),
          expiry_max: u64(offer!.expiry),
        });
        res = await act(D.order_engine, "protected_buy", [me, sym(P.id), terms, addr(p.chosen.v.adapter), u64(offerId), deadline()], st);
      }
      if (goal) {
        const got = BigInt((res.value as Record<string, bigint>).received);
        const kind = enumVal("Sell", i128(got), i128(goal), i128(limitMinOut(got, goal)));
        // the purchase is final at this point: a refused second signature must not look like a failed purchase
        await act(D.order_engine, "create_order", [me, me, sym(P.id), kind, u64(BigInt(Math.floor(Date.now() / 1000) + 30 * 86400))], (m) => st("Sell target: " + m)).catch(
          (e: Error) => (targetError = e.message),
        );
      }
      return res;
    });
    if (!r) return;
    const v = r.value as Record<string, bigint>;
    setDone({
      hash: r.hash,
      got: BigInt(v.received),
      paid: BigInt(v.spent) + BigInt(v.premium),
      floor: offer ? atLeast(offer, p.minOut) : null,
      until: offer ? day(offer.expiry) : "",
      strike: offer ? offer.payoff[1] : 0n,
      target: goal,
      targetError,
    });
    offers.refresh();
    quotes.refresh();
    bal.refresh();
  }

  const floor = offer && bought ? atLeast(offer, p.minOut) : null;
  const any = levels.some(Boolean);
  // MetaMask authorizes the escrow only; a Stellar wallet signs every transaction; the ML-DSA key signs in the browser, without a prompt
  const signatures = w.actAs === "smart" && !w.address ? 0 : 1 + (goal ? 1 : 0) + (spot && w.actAs !== "evm" ? 1 : 0);

  return (
    <>
      <PageHeader title={`Buy ${P.noun}`} sub={`Choose what it is worth at least, before you buy. ${P.blurb}`} />
      <div className="grid gap-4 lg:grid-cols-[1fr_1.05fr] lg:items-start">
        <Card>
          <div className="space-y-7">
            <ProductPicker />

            <Question label="How much do you want to spend?" note={bal.data != null ? `You have ${usd(bal.data)}` : undefined}>
              <div className="relative">
                <Input aria-label="Spend" value={spend} onChange={(e) => setSpend(e.target.value)} inputMode="decimal" className="pr-24 !text-2xl font-semibold" />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">TESTUSD</span>
              </div>
              <div className="mt-2 flex gap-2">
                {["250", "500", "1000"].map((v) => (
                  <Chip key={v} onClick={() => setSpend(v)} active={spend === v}>{Number(v).toLocaleString("en-US")}</Chip>
                ))}
              </div>
            </Question>

            <Question label="How much should be guaranteed?">
              <div className="space-y-2" role="radiogroup" aria-label="Guaranteed worth">
                {!any && (
                  <Empty>{offers.loading || plan.loading || quotes.loading ? "Getting live prices…" : bought ? "No guaranteed price is on sale for this amount right now. Try a smaller amount." : "Enter an amount first."}</Empty>
                )}
                {any &&
                  levels.map((o, i) =>
                    o && bought ? (
                      <Choice
                        key={LEVEL_NAMES[i]}
                        selected={level === i}
                        onSelect={() => setLevel(i)}
                        title={`At least $${worthText(atLeast(o, p.minOut))}`}
                        sub={`$${fpx(o.payoff[1])} per ${P.unit} guaranteed on ${day(o.expiry)}`}
                        side={<>costs<br /><strong>${f7(premiumOf(o, p.minOut))}</strong></>}
                      />
                    ) : (
                      <Choice key={LEVEL_NAMES[i]} selected={false} onSelect={() => {}} disabled title={LEVEL_NAMES[i]} sub={bought ? "Not on sale for this amount right now" : "…"} />
                    ),
                  )}
                <Choice selected={spot} onSelect={() => setLevel(NONE)} title="No guarantee" sub={`Just buy. If ${P.noun} falls, so does your money.`} side="free" />
              </div>
            </Question>

            {!spot && <DatePicker d={until} any={quotes.any} shown={offer?.expiry ?? null} />}

            <Question label="Sell when it rises to" note="optional">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xl font-semibold text-mute">$</span>
                <Input aria-label="Sell when it rises to" value={target} placeholder="not used" onChange={(e) => setTarget(e.target.value)} inputMode="decimal" className="pl-8 !text-xl font-semibold placeholder:font-normal placeholder:text-mute/70" />
              </div>
              <div className="mt-2 flex gap-2">
                {[5n, 10n, 20n].map((c) => {
                  const v = spotPx ? fpx((spotPx * (100n + c)) / 100n).replace(/,/g, "") : "";
                  const on = !!v && target === v;
                  return <Chip key={String(c)} onClick={() => setTarget(on ? "" : v)} disabled={!v} active={on}>+{String(c)}%</Chip>;
                })}
              </div>
              {goalBad && <p className="mt-2 text-sm text-warn">Choose a price above today&apos;s{spotPx ? ` $${fpx(spotPx)}` : ""}.</p>}
            </Question>
          </div>

          <Advanced title="Details & settings">
            <Field label="Pool" hint={venue === AUTO ? `Uses whichever pool gives the most ${P.id} right now.` : venues.find((v) => v.adapter === venue)?.note}>
              <Select value={venue} onChange={(e) => setVenue(e.target.value)}>
                <option value={AUTO}>Best price (automatic){p && venue === AUTO ? `: ${p.chosen.v.name}` : ""}</option>
                {venues.map((v) => (
                  <option key={v.key} value={v.adapter}>
                    {v.name}
                    {p ? ` · ${Q(p.quotes.find((q) => q.v.adapter === v.adapter)?.out ?? 0n)}` : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Max slippage (%)">
              <Input value={slip} onChange={(e) => setSlip(e.target.value)} />
            </Field>
            {bought && (
              <div className="text-sm">
                <Line k="Pool price" v={`$${fpx(price)}`} />
                <Line k={`Market price (${P.source})`} v={spotPx ? `$${fpx(spotPx)}` : <span className="text-warn">not live</span>} />
                <Line k="Least you receive" v={Q(p.minOut)} />
                {offer && <Line k="Sold by" v={offer.offer ? <>offer #{String(offer.offer.id)} · <Addr a={offer.offer.writer} /></> : "the SIDERIQ demo writer; the offer is opened when you buy"} />}
                {offer && <Line k="Type" v={`Put ${fpx(offer.payoff[1])}, cash-settled, fully collateralized`} />}
                <Line k="Signed with" v={w.actAs === "smart" ? <Badge tone="ok">ML-DSA-65 smart account</Badge> : w.actAs === "evm" ? <Badge tone="ok">MetaMask key (EIP-712)</Badge> : `${w.walletName ?? "wallet"} (Ed25519)`} />
              </div>
            )}
            {offer && bought && (
              <div className="py-3">
                <p className="mb-2 text-sm font-medium text-fg">Profit and loss at every price</p>
                <PayoffChart product={P} mode="protected" payoff={offer.payoff} qty={p.minOut} own={p.out} premium={premium} entry={price!} spot={spotPx} when={day(offer.expiry)} />
              </div>
            )}
            <p className="text-xs text-mute">
              The guaranteed price is checked once, on its date. Before that date your {P.noun} can be worth less than the guaranteed amount. If no valid market price exists on that date, the
              guarantee is cancelled and its cost is refunded.
            </p>
          </Advanced>
        </Card>

        <div className="min-w-0 space-y-4 lg:sticky lg:top-6">
          {offer && bought && lim && (
            <ValuePanel product={P} terms={offer} qty={p.minOut} own={p.out} paid={total!} spot={spotPx} when={day(offer.expiry)} />
          )}
          <Card>
            <div className="space-y-5">
              {bought && (spot || offer) ? (
                <div>
                  <p className="text-lg text-fg">
                    You buy about <strong>{Q(p.out)}</strong> for {usd(amt!)}.{" "}
                    {offer && floor !== null ? (
                      <>On {day(offer.expiry)} it is worth <strong>at least ${worthText(floor)}</strong>, whatever {P.noun} costs then.</>
                    ) : (
                      <>Without a guarantee, it is worth whatever {P.noun} costs.</>
                    )}
                    {goal && !goalBad && <> If it reaches <strong>${fpx(goal)}</strong> within 30 days, it is sold for you.</>}
                  </p>
                  <div className="mt-4">
                    <Line k={P.name} v={usd(amt!)} />
                    {offer && <Line k="Guaranteed price" v={usd(premium)} />}
                    <Line k="Total you pay" v={usd(total!)} />
                  </div>
                  {signatures > 1 && <p className="mt-3 text-sm text-mute">Your wallet asks for {signatures} signatures.</p>}
                </div>
              ) : (
                <p className="text-base text-mute">{plan.loading || offers.loading ? "Getting the best price…" : "Enter an amount and choose a limit to see what happens."}</p>
              )}
              {bought && price && <PriceGap price={price} reference={spotPx} unit={P.unit} />}
              {p && p.out === 0n && <p className="text-sm text-warn">The pools cannot fill this amount.</p>}
              {plan.error && <p className="text-sm text-bad">{plan.error}</p>}
            {short && (
              <div className="flex flex-wrap items-center gap-3 text-sm text-warn">
                <span>Not enough TESTUSD on this Stellar account.</span>
                {w.actor?.startsWith("C") ? (
                  <Button kind="ghost" disabled={drip.busy} onClick={getUsd}>
                    {drip.busy ? "Sending…" : "Get 5,000 test TESTUSD"}
                  </Button>
                ) : (
                  <span>Get test dollars on the home page.</span>
                )}
              </div>
            )}
            {capMsg && <p className="text-sm text-warn">{capMsg}</p>}
            {drip.msg && <p className={`text-xs ${drip.err ? "text-bad" : "text-ok"}`}>{drip.msg}</p>}

            {w.canAct ? (
              <Button onClick={go} disabled={!w.actor || !bought || (!spot && !offer) || goalBad || tx.busy || short || !!capMsg}>
                {tx.busy ? "Working…" : floor !== null ? `Buy with at least $${worthText(floor)} guaranteed` : `Buy ${P.noun}`}
              </Button>
            ) : ev.address && EVM_ACCOUNTS_ENABLED && !ev.stellarDeployed ? (
              <Question label="How should your account be protected?">
                <AccountChoice
                  normalSub="Your MetaMask key controls it. Nothing extra to keep."
                  normalAction={
                    <div className="flex flex-wrap items-center gap-2">
                      <Button onClick={() => ev.createStellarAccount().catch(() => {})} disabled={!!ev.creatingAccount}>
                        {ev.creatingAccount ? "Creating…" : "Create my Stellar account"}
                      </Button>
                      {ev.creatingAccount && <span className="text-xs text-mute">{ev.creatingAccount}</span>}
                    </div>
                  }
                />
              </Question>
            ) : (
              <Question label="Which account do you want to use?">
                <AccountChoice
                  normalSub="Your wallet's own key controls it. Nothing extra to keep."
                  normalAction={
                    <Button onClick={w.connect} disabled={w.connecting}>
                      {w.connecting ? "Connecting…" : "Connect wallet to continue"}
                    </Button>
                  }
                />
              </Question>
            )}
            <TxStatus s={tx} />
              {done && (
                <div className="rounded-md border border-ok/30 bg-ok/5 p-4">
                  <p className="text-base text-fg">
                    You own <strong>{Q(done.got)}</strong>.{" "}
                    {done.floor !== null ? <>On {done.until} it is worth at least <strong>${worthText(done.floor)}</strong>, whatever happens to the price.</> : null}
                    {done.target && !done.targetError && <> It is sold for you if it reaches ${fpx(done.target)}.</>}
                  </p>
                  {done.targetError && <p className="mt-2 text-sm text-warn">The purchase went through, but the sell target was not placed. You can set it on the Sell page.</p>}
                  <p className="mt-2 text-sm text-mute">
                    Paid {usd(done.paid)} · <TxLink hash={done.hash} /> · <Link href="/portfolio" className="font-medium text-accent hover:underline">See my gold</Link>
                  </p>
                </div>
              )}
            </div>
          </Card>
          <Link href="/transfer" className="flex items-center justify-between gap-4 rounded-xl bg-panel p-5 hover:bg-well">
            <span>
              <span className="block font-semibold text-fg">Paying from Ethereum?</span>
              <span className="mt-0.5 block text-sm text-mute">Send the same order from Arbitrum with MetaMask. LayerZero carries it to Stellar.</span>
            </span>
            <span aria-hidden className="text-xl text-accent">→</span>
          </Link>
        </div>
      </div>
    </>
  );
}
