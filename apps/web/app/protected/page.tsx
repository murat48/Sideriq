"use client";
import { useState } from "react";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Stat, TxLink, TxStatus, useAsync, useTx } from "@/components/ui";
import { PayoffChart } from "@/components/PayoffChart";
import { D, VENUES } from "@/lib/config";
import { f7, fpx, maxPayoutPerUnit, rel, safeP7, ts, type PayoffNative } from "@/lib/format";
import { allOffers, ammQuote, quoteFill, spotPrice, type Offer } from "@/lib/protocol";
import { addr, balance, enumVal, i128, none, struct, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { ProductPicker, useProduct } from "@/lib/products";
import { useAct } from "@/lib/act";
import { requestTestUsd } from "@/lib/onboard";
import { EVM_ACCOUNTS_ENABLED, evmSpendLimit } from "@/lib/evmAccount";
import { useEvmWallet } from "@/lib/evm";

const S7 = 10_000_000n;
const AUTO = "auto";
const usd = (v: bigint, dp = 2) => `${f7(v, dp)} TESTUSD`;
const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Plain-language name of a protection offer. */
function coverLabel(p: PayoffNative) {
  return p[0] === "PutSpread" ? `Covers drops from $${fpx(p[1])} to $${fpx(p[2])}` : `Covers drops below $${fpx(p[1])}`;
}

/**
 * Universal Protected Order: one Stellar transaction escrows funds, buys the
 * RWA on the spot venue (limit + min-out enforced) and buys a fully
 * collateralized put / put spread for the acquired quantity. If either leg
 * fails its constraints the whole transaction reverts; nothing is half-done.
 *
 * The default view asks only for an amount and a protection level: the venue
 * with the best quote is picked automatically and the limit price follows
 * from the slippage tolerance. Both can be overridden under "Advanced".
 *
 * "Just buy gold" is the same purchase without protection: an engine Buy order
 * (escrow, then execute on the chosen venue with min-out and limit enforced).
 */
export default function Protected() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const ev = useEvmWallet();
  const { product: P } = useProduct();
  const Q = (v: bigint) => `${f7(v, P.qtyDp)} ${P.id}`;
  // The TEST AMM is a single TESTUSD/TGOLD pool; Soroswap and Aquarius serve every product.
  const venues = VENUES.filter((v) => P.id === "TGOLD" || v.key !== "test_amm");
  const [spend, setSpend] = useState("1000");
  // "protected": gold + protection until a set date; "spot": just buy gold now
  const [mode, setMode] = useState<"protected" | "spot">("protected");
  const spot = mode === "spot";
  const [offerId, setOfferId] = useState<string>("");
  const [venue, setVenue] = useState<string>(AUTO);
  const [slip, setSlip] = useState("1.0");
  const [limitOverride, setLimitOverride] = useState("");
  const [done, setDone] = useState<{ hash: string; value: Record<string, bigint> } | null>(null);

  const offers = useAsync(allOffers, [], 30_000);
  const bal = useAsync(async () => (w.actor ? balance(D.testusd, w.actor) : null), [w.actor], 20_000);
  const now = Date.now() / 1000;
  const open = (offers.data ?? []).filter((o) => o.status[0] === "Open" && Number(o.valid_until) > now + 60 && o.qty_filled < o.qty_total && !o.designated_buyer && o.instrument === P.id);
  const offer = open.find((o) => String(o.id) === offerId) ?? open[0] ?? null;

  const amt = safeP7(spend);
  const plan = useAsync(async () => {
    if (!amt || (!spot && !offer)) return null;
    const quotes = await Promise.all(
      venues.map(async (v) => ({ v, out: await ammQuote(D.testusd, P.token, amt, v.adapter).catch(() => 0n) })),
    );
    const best = quotes.reduce((a, b) => (b.out > a.out ? b : a), quotes[0]);
    const chosen = venue === AUTO ? best : (quotes.find((q) => q.v.adapter === venue) ?? best);
    const out = chosen.out;
    if (out <= 0n) return { quotes, chosen, out, minOut: 0n, protectQty: 0n, premium: 0n, ref: null, price: 0n, limit: 0n };
    const bps = BigInt(Math.round(Number(slip) * 100) || 0);
    const minOut = (out * (10_000n - bps)) / 10_000n;
    const remaining = offer ? offer.qty_total - offer.qty_filled : 0n;
    const protectQty = spot || !offer ? 0n : minOut < remaining ? minOut : remaining;
    const [premium] = protectQty > 0n ? await quoteFill(offer!.id, protectQty) : [0n, 0n];
    const ref = await spotPrice(P.id).catch(() => null);
    // Any fill that meets min-out also meets this limit, so the default never adds its own failure mode.
    const autoLimit = minOut > 0n ? (amt * S7 + minOut - 1n) / minOut : 0n;
    return { quotes, chosen, out, minOut, protectQty, premium, ref, price: (amt * S7) / out, limit: autoLimit };
  }, [spend, slip, offer?.id, venue, mode, P.id]);

  const p = plan.data;
  const lim = limitOverride ? safeP7(limitOverride) : (p?.limit ?? null);
  const total = p && amt ? amt + p.premium : null;
  const short = total != null && bal.data != null && bal.data < total;
  // A MetaMask-controlled account has its own spending caps (account policy); check them before asking for a signature.
  const cap = useAsync(async () => (w.actAs === "evm" && w.actor ? evmSpendLimit(w.actor, D.testusd) : null), [w.actAs, w.actor, done?.hash], 30_000);
  const capMsg =
    cap.data && total != null
      ? total > cap.data.perTx
        ? `Your MetaMask account can spend at most ${f7(cap.data.perTx)} TESTUSD per transaction. Lower the amount.`
        : cap.data.spentToday + total > cap.data.perDay
          ? `Your MetaMask account's daily limit is ${f7(cap.data.perDay)} TESTUSD; ${f7(cap.data.spentToday)} is already used today.`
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
    if (spot) return goSpot();
    if (!p || !offer || !amt || !lim || !w.actor) return;
    const payoff = offer.payoff[0] === "Put" ? enumVal("Put", i128(offer.payoff[1])) : enumVal("PutSpread", i128(offer.payoff[1]), i128(offer.payoff[2]));
    const terms = struct({
      spot_amount_in: i128(amt),
      min_qty_out: i128(p.minOut),
      limit_price: i128(lim),
      payoff,
      protect_qty: i128(p.protectQty),
      max_premium: i128(p.premium),
      expiry_min: u64(offer.expiry),
      expiry_max: u64(offer.expiry),
    });
    const deadline = u64(BigInt(Math.floor(Date.now() / 1000) + 600));
    const r = await tx.run((st) => act(D.order_engine, "protected_buy", [addr(w.actor!), sym(P.id), terms, addr(p.chosen.v.adapter), u64(offer.id), deadline], st));
    if (r) {
      setDone({ hash: r.hash, value: r.value as Record<string, bigint> });
      offers.refresh();
      bal.refresh();
    }
  }

  /** Spot buy without protection: escrow a Buy order, then execute it on the chosen venue (two signatures). */
  async function goSpot() {
    if (!p || !amt || !lim || !w.actor) return;
    const kind = enumVal("Buy", i128(amt), i128(lim), i128(p.minOut));
    const deadline = u64(BigInt(Math.floor(Date.now() / 1000) + 600));
    const r = await tx.run(async (st) => {
      const created = await act(D.order_engine, "create_order", [addr(w.actor!), addr(w.actor!), sym(P.id), kind, deadline], (m) => st("1/2 Escrow: " + m));
      return act(D.order_engine, "execute", [u64(BigInt(created.value as bigint)), addr(p.chosen.v.adapter), none()], (m) => st("2/2 Buy: " + m), false);
    });
    if (r) {
      setDone({ hash: r.hash, value: r.value as Record<string, bigint> });
      bal.refresh();
    }
  }

  const maxPayout = p && offer ? (p.protectQty * maxPayoutPerUnit(offer.payoff)) / S7 : 0n;

  return (
    <>
      <PageHeader
        title={spot ? `Buy ${P.noun}` : `Buy ${P.noun} with protection`}
        sub={
          <>
            {spot
              ? `Buy ${P.id} now at the best price on Soroswap or Aquarius. No end date, no protection.`
              : `Buy ${P.id} and, in the same transaction, protection that pays you if its price falls. If anything fails, nothing is executed.`}{" "}
            {P.blurb}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <div className="space-y-5">
            <div>
              <div className="mb-1 text-sm font-medium text-white">What do you want to buy?</div>
              <ProductPicker />
              {P.fixture && (
                <p className="mt-1 text-xs text-amber-300">FIXTURE price: set by the SIDERIQ deployer key, not market data.</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["spot", `Just buy ${P.noun}`, "Now, at the market price. No end date."],
                  ["protected", `${P.name} + protection`, "Also pays you if the price falls below a level by a set date."],
                ] as const
              ).map(([m, title, text]) => (
                <button
                  key={m}
                  onClick={() => {
                    setMode(m);
                    setDone(null);
                  }}
                  className={`rounded-lg border p-3 text-left ${mode === m ? "border-ice bg-ice/10" : "border-line hover:border-ice/50"}`}
                >
                  <div className="text-sm font-medium text-white">{title}</div>
                  <div className="mt-0.5 text-xs text-mute">{text}</div>
                </button>
              ))}
            </div>

            <div>
              <div className="mb-1 flex items-baseline justify-between">
                <span className="text-sm font-medium text-white">1. How much do you want to spend?</span>
                {bal.data != null && <span className="text-xs text-mute">Balance: {usd(bal.data)}</span>}
              </div>
              <div className="relative">
                <Input value={spend} onChange={(e) => setSpend(e.target.value)} inputMode="decimal" className="pr-24 text-lg" />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">TESTUSD</span>
              </div>
              <div className="mt-2 flex gap-2">
                {["250", "500", "1000"].map((v) => (
                  <button key={v} onClick={() => setSpend(v)} className={`rounded-md border px-2.5 py-1 text-xs ${spend === v ? "border-ice text-ice" : "border-line text-mute hover:text-white"}`}>
                    {Number(v).toLocaleString("en-US")}
                  </button>
                ))}
              </div>
            </div>

            {!spot && (
            <div>
              <div className="mb-2 text-sm font-medium text-white">2. Choose your protection</div>
              {offers.loading && !offers.data ? (
                <Empty>Loading protection offers…</Empty>
              ) : open.length === 0 ? (
                <Empty>No protection offers for {P.id} are open right now. You can still choose &quot;Just buy {P.noun}&quot;.</Empty>
              ) : (
                <div className="space-y-2">
                  {open.map((o) => (
                    <OfferChoice key={String(o.id)} o={o} unit={P.unit} selected={offer?.id === o.id} onSelect={() => setOfferId(String(o.id))} />
                  ))}
                </div>
              )}
            </div>
            )}

            {spot && p && p.out > 0n && (
              <div className="rounded-lg border border-line bg-ink/50 p-4">
                <div className="mb-2 text-sm font-medium text-white">2. Review</div>
                <Line k="You receive" v={`≈ ${Q(p.out)}`} />
                <Line k="At least" v={Q(p.minOut)} />
                <Line k="Total you pay" v={<span className="text-white">{usd(amt!)}</span>} />
                <p className="mt-3 text-sm text-mute">
                  Two signatures: the first puts your TESTUSD in escrow, the second buys the {P.id}. If the price moves beyond your limit, the buy
                  fails and you can cancel the escrow on the Spot trading page.
                </p>
              </div>
            )}

            {!spot && p && offer && p.out > 0n && (
              <div className="rounded-lg border border-line bg-ink/50 p-4">
                <div className="mb-2 text-sm font-medium text-white">3. Review</div>
                <Line k="You receive" v={`≈ ${Q(p.out)}`} />
                <Line k="Protection cost" v={usd(p.premium)} />
                <Line k="Total you pay" v={<span className="text-white">{usd(total!)}</span>} />
                <p className="mt-3 text-sm text-mute">
                  {offer.payoff[0] === "PutSpread"
                    ? `If ${P.noun} is below $${fpx(offer.payoff[1])} on ${day(offer.expiry)}, you get paid for the drop down to $${fpx(offer.payoff[2])}: up to ${usd(maxPayout)}.`
                    : `If ${P.noun} is below $${fpx(offer.payoff[1])} on ${day(offer.expiry)}, you get paid for the drop: up to ${usd(maxPayout)}.`}
                </p>
              </div>
            )}
            {p && p.out === 0n && <p className="text-sm text-amber-300">No liquidity for this amount on the selected venue.</p>}
            {plan.error && <p className="text-sm text-rose-300">{plan.error}</p>}
            {short && (
              <div className="flex flex-wrap items-center gap-3 text-sm text-amber-300">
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
            {capMsg && <p className="text-sm text-amber-300">{capMsg}</p>}
            {drip.msg && <p className={`text-xs ${drip.err ? "text-rose-300" : "text-emerald-300"}`}>{drip.msg}</p>}

            {w.canAct ? (
              <Button onClick={go} disabled={!w.actor || !p || (!spot && !offer) || p.out === 0n || !lim || tx.busy || short || !!capMsg}>
                {tx.busy ? "Working…" : spot ? `Buy ${P.noun}` : "Buy & protect"}
              </Button>
            ) : ev.address && EVM_ACCOUNTS_ENABLED && !ev.stellarDeployed ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => ev.createStellarAccount().catch(() => {})} disabled={!!ev.creatingAccount}>
                  {ev.creatingAccount ? "Creating…" : "Create my Stellar account"}
                </Button>
                <span className="text-xs text-mute">{ev.creatingAccount ?? "Controlled by your MetaMask key. No Stellar wallet needed, no MetaMask prompt for this step."}</span>
              </div>
            ) : (
              <Button onClick={w.connect} disabled={w.connecting}>
                {w.connecting ? "Connecting…" : "Connect wallet to continue"}
              </Button>
            )}
            <TxStatus s={tx} />
          </div>

          <Advanced title="Advanced settings & details">
            <Field label="Trading venue" hint={venue === AUTO ? `Uses whichever pool gives the most ${P.id} right now.` : venues.find((v) => v.adapter === venue)?.note}>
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
            <div className="grid grid-cols-2 gap-3">
              <Field label="Max slippage (%)">
                <Input value={slip} onChange={(e) => setSlip(e.target.value)} />
              </Field>
              <Field label={`Max price / ${P.id}`}>
                <Input value={limitOverride} placeholder={p?.limit ? fpx(p.limit) : "auto"} onChange={(e) => setLimitOverride(e.target.value)} />
              </Field>
            </div>
            {p && (spot || offer) && p.out > 0n && (
              <div className="space-y-1 text-sm">
                <Line k="Spot quote" v={`${Q(p.out)} @ ${fpx(p.price)}`} />
                <Line k={`Minimum ${P.id} out`} v={f7(p.minOut, P.qtyDp)} />
                {!spot && <Line k="Protected quantity" v={f7(p.protectQty, P.qtyDp)} />}
                <Line k="Limit price" v={lim ? fpx(lim) : "—"} />
                <Line k={spot ? "Escrow" : "Escrow (spend + max premium)"} v={usd(total!)} />
                <Line k={`Oracle reference (${P.source})`} v={p.ref ? fpx(p.ref.price) : <span className="text-amber-300">stale</span>} />
                {!spot && offer && <Line k="Option offer" v={<>#{String(offer.id)} · writer <Addr a={offer.writer} /></>} />}
                <Line k="Authorized by" v={w.actAs === "smart" ? <Badge tone="ok">ML-DSA-65 smart account</Badge> : w.actAs === "evm" ? <Badge tone="ok">MetaMask key (EIP-712, secp256k1)</Badge> : `${w.walletName ?? "wallet"} (Ed25519)`} />
                {lim && p.price > lim && <p className="pt-1 text-amber-300">The quote is above your max price; the order would revert.</p>}
              </div>
            )}
            <p className="text-xs text-mute">
              One transaction: escrow → swap on the venue (min-out and max price enforced) → option fill for the received quantity. The
              order engine checks its own token balances, so a venue cannot short-change you.
            </p>
          </Advanced>
        </Card>

        <Card title={spot ? "What you hold" : "What happens at expiry"} className="lg:col-span-3">
          {spot ? (
            <p className="text-sm text-mute">
              Your {P.id} follows the price of {P.noun}, up or down, with no end date. There is no protection: if the price falls, what you hold is
              worth less. Want a safety net? Choose &quot;{P.name} + protection&quot;.
            </p>
          ) : p && offer && p.protectQty > 0n ? (
            <>
              <PayoffChart mode="protected" payoff={offer.payoff} qty={p.protectQty} premium={p.premium} entry={p.price} spot={p.ref?.price} />
              <p className="mt-3 text-sm text-mute">
                Solid line: your {P.id} plus protection. Dashed line: {P.id} alone.{" "}
                {offer.payoff[0] === "PutSpread"
                  ? `Losses are covered between $${fpx(offer.payoff[1])} and $${fpx(offer.payoff[2])}; below that the cover stops, which is why it costs less than full protection.`
                  : `Losses below $${fpx(offer.payoff[1])} are covered.`}{" "}
                Expires {ts(offer.expiry)} ({rel(offer.expiry)}).
              </p>
            </>
          ) : (
            <Empty>Enter an amount and choose a protection level to see the outcome.</Empty>
          )}
          {done && (
            <div className="mt-4 rounded-md border border-emerald-400/30 bg-emerald-400/5 p-3 text-sm">
              <div className="mb-2 text-emerald-300">
                {spot ? `Done: ${P.id} bought` : `Done: ${P.id} bought and protected in one transaction`} · <TxLink hash={done.hash} />
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <Stat label="Paid" value={f7(done.value.spent)} sub={`TESTUSD for ${P.id}`} />
                <Stat label="Received" value={f7(done.value.received, P.qtyDp)} sub={P.id} />
                {!spot && <Stat label="Protection" value={f7(done.value.premium)} sub={`TESTUSD · position #${String(done.value.option_position)}`} />}
              </div>
              <p className="mt-2 text-mute">See it in your Portfolio.</p>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function OfferChoice({ o, unit, selected, onSelect }: { o: Offer; unit: string; selected: boolean; onSelect: () => void }) {
  return (
    <button
      onClick={onSelect}
      className={`w-full rounded-lg border p-3 text-left transition ${selected ? "border-ice bg-ice/10" : "border-line hover:border-ice/50"}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-white">{coverLabel(o.payoff)}</span>
        <span className={`h-3.5 w-3.5 rounded-full border ${selected ? "border-ice bg-ice" : "border-line"}`} />
      </div>
      <div className="mt-0.5 text-xs text-mute">
        Until {day(o.expiry)} · ${fpx(o.premium_per_unit)} per {unit} · up to {f7(o.qty_total - o.qty_filled, 0)} {unit}
      </div>
    </button>
  );
}

function Line({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-0.5">
      <span className="text-mute">{k}</span>
      <span className="text-right font-mono">{v}</span>
    </div>
  );
}
