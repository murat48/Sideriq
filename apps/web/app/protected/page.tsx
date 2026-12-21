"use client";
import { useState } from "react";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Stat, TxLink, TxStatus, useAsync, useTx } from "@/components/ui";
import { PayoffChart } from "@/components/PayoffChart";
import { D, VENUES } from "@/lib/config";
import { f7, maxPayoutPerUnit, rel, safeP7, ts, type PayoffNative } from "@/lib/format";
import { allOffers, ammQuote, quoteFill, spotPrice, type Offer } from "@/lib/protocol";
import { addr, balance, enumVal, i128, struct, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";

const S7 = 10_000_000n;
const AUTO = "auto";
const usd = (v: bigint, dp = 2) => `${f7(v, dp)} TESTUSD`;
const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Plain-language name of a protection offer. */
function coverLabel(p: PayoffNative) {
  return p[0] === "PutSpread" ? `Covers drops from $${f7(p[1], 0)} to $${f7(p[2], 0)}` : `Covers drops below $${f7(p[1], 0)}`;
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
 */
export default function Protected() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const [spend, setSpend] = useState("1000");
  const [offerId, setOfferId] = useState<string>("");
  const [venue, setVenue] = useState<string>(AUTO);
  const [slip, setSlip] = useState("1.0");
  const [limitOverride, setLimitOverride] = useState("");
  const [done, setDone] = useState<{ hash: string; value: Record<string, bigint> } | null>(null);

  const offers = useAsync(allOffers, [], 30_000);
  const bal = useAsync(async () => (w.actor ? balance(D.testusd, w.actor) : null), [w.actor], 20_000);
  const now = Date.now() / 1000;
  const open = (offers.data ?? []).filter((o) => o.status[0] === "Open" && Number(o.valid_until) > now + 60 && o.qty_filled < o.qty_total && !o.designated_buyer);
  const offer = open.find((o) => String(o.id) === offerId) ?? open[0] ?? null;

  const amt = safeP7(spend);
  const plan = useAsync(async () => {
    if (!amt || !offer) return null;
    const quotes = await Promise.all(
      VENUES.map(async (v) => ({ v, out: await ammQuote(D.testusd, D.tgold, amt, v.adapter).catch(() => 0n) })),
    );
    const best = quotes.reduce((a, b) => (b.out > a.out ? b : a), quotes[0]);
    const chosen = venue === AUTO ? best : (quotes.find((q) => q.v.adapter === venue) ?? best);
    const out = chosen.out;
    if (out <= 0n) return { quotes, chosen, out, minOut: 0n, protectQty: 0n, premium: 0n, ref: null, price: 0n, limit: 0n };
    const bps = BigInt(Math.round(Number(slip) * 100) || 0);
    const minOut = (out * (10_000n - bps)) / 10_000n;
    const remaining = offer.qty_total - offer.qty_filled;
    const protectQty = minOut < remaining ? minOut : remaining;
    const [premium] = protectQty > 0n ? await quoteFill(offer.id, protectQty) : [0n, 0n];
    const ref = await spotPrice("TGOLD").catch(() => null);
    // Any fill that meets min-out also meets this limit, so the default never adds its own failure mode.
    const autoLimit = minOut > 0n ? (amt * S7 + minOut - 1n) / minOut : 0n;
    return { quotes, chosen, out, minOut, protectQty, premium, ref, price: (amt * S7) / out, limit: autoLimit };
  }, [spend, slip, offer?.id, venue]);

  const p = plan.data;
  const lim = limitOverride ? safeP7(limitOverride) : (p?.limit ?? null);
  const total = p && amt ? amt + p.premium : null;
  const short = total != null && bal.data != null && bal.data < total;

  async function go() {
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
    const r = await tx.run((st) => act(D.order_engine, "protected_buy", [addr(w.actor!), sym("TGOLD"), terms, addr(p.chosen.v.adapter), u64(offer.id), deadline], st));
    if (r) {
      setDone({ hash: r.hash, value: r.value as Record<string, bigint> });
      offers.refresh();
      bal.refresh();
    }
  }

  const maxPayout = p && offer ? (p.protectQty * maxPayoutPerUnit(offer.payoff)) / S7 : 0n;

  return (
    <>
      <PageHeader
        title="Buy gold with protection"
        sub="Buy TGOLD and, in the same transaction, protection that pays you if the gold price falls. If anything fails, nothing is executed."
      />
      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <div className="space-y-5">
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

            <div>
              <div className="mb-2 text-sm font-medium text-white">2. Choose your protection</div>
              {offers.loading && !offers.data ? (
                <Empty>Loading protection offers…</Empty>
              ) : open.length === 0 ? (
                <Empty>No protection offers are open right now.</Empty>
              ) : (
                <div className="space-y-2">
                  {open.map((o) => (
                    <OfferChoice key={String(o.id)} o={o} selected={offer?.id === o.id} onSelect={() => setOfferId(String(o.id))} />
                  ))}
                </div>
              )}
            </div>

            {p && offer && p.out > 0n && (
              <div className="rounded-lg border border-line bg-ink/50 p-4">
                <div className="mb-2 text-sm font-medium text-white">3. Review</div>
                <Line k="You receive" v={`≈ ${f7(p.out, 4)} TGOLD`} />
                <Line k="Protection cost" v={usd(p.premium)} />
                <Line k="Total you pay" v={<span className="text-white">{usd(total!)}</span>} />
                <p className="mt-3 text-sm text-mute">
                  {offer.payoff[0] === "PutSpread"
                    ? `If gold is below $${f7(offer.payoff[1], 0)} on ${day(offer.expiry)}, you get paid for the drop down to $${f7(offer.payoff[2], 0)}: up to ${usd(maxPayout)}.`
                    : `If gold is below $${f7(offer.payoff[1], 0)} on ${day(offer.expiry)}, you get paid for the drop: up to ${usd(maxPayout)}.`}
                </p>
              </div>
            )}
            {p && p.out === 0n && <p className="text-sm text-amber-300">No liquidity for this amount on the selected venue.</p>}
            {plan.error && <p className="text-sm text-rose-300">{plan.error}</p>}
            {short && <p className="text-sm text-amber-300">Not enough TESTUSD. Get test dollars on the home page.</p>}

            {w.address ? (
              <Button onClick={go} disabled={!w.actor || !p || !offer || p.out === 0n || !lim || tx.busy || short}>
                {tx.busy ? "Working…" : "Buy & protect"}
              </Button>
            ) : (
              <Button onClick={w.connect} disabled={w.connecting}>
                {w.connecting ? "Connecting…" : "Connect wallet to continue"}
              </Button>
            )}
            <TxStatus s={tx} />
          </div>

          <Advanced title="Advanced settings & details">
            <Field label="Trading venue" hint={venue === AUTO ? "Uses whichever pool gives the most TGOLD right now." : VENUES.find((v) => v.adapter === venue)?.note}>
              <Select value={venue} onChange={(e) => setVenue(e.target.value)}>
                <option value={AUTO}>Best price (automatic){p && venue === AUTO ? `: ${p.chosen.v.name}` : ""}</option>
                {VENUES.map((v) => (
                  <option key={v.key} value={v.adapter}>
                    {v.name}
                    {p ? ` · ${f7(p.quotes.find((q) => q.v.adapter === v.adapter)?.out ?? 0n, 4)} TGOLD` : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Max slippage (%)">
                <Input value={slip} onChange={(e) => setSlip(e.target.value)} />
              </Field>
              <Field label="Max price / TGOLD">
                <Input value={limitOverride} placeholder={p?.limit ? f7(p.limit) : "auto"} onChange={(e) => setLimitOverride(e.target.value)} />
              </Field>
            </div>
            {p && offer && p.out > 0n && (
              <div className="space-y-1 text-sm">
                <Line k="Spot quote" v={`${f7(p.out, 4)} TGOLD @ ${f7(p.price)}`} />
                <Line k="Minimum TGOLD out" v={f7(p.minOut, 4)} />
                <Line k="Protected quantity" v={f7(p.protectQty, 4)} />
                <Line k="Limit price" v={lim ? f7(lim) : "—"} />
                <Line k="Escrow (spend + max premium)" v={usd(total!)} />
                <Line k="Oracle reference (Reflector)" v={p.ref ? f7(p.ref.price) : <span className="text-amber-300">stale</span>} />
                <Line k="Option offer" v={<>#{String(offer.id)} · writer <Addr a={offer.writer} /></>} />
                <Line k="Authorized by" v={w.actAs === "smart" ? <Badge tone="ok">ML-DSA-65 smart account</Badge> : `${w.walletName ?? "wallet"} (Ed25519)`} />
                {lim && p.price > lim && <p className="pt-1 text-amber-300">The quote is above your max price; the order would revert.</p>}
              </div>
            )}
            <p className="text-xs text-mute">
              One transaction: escrow → swap on the venue (min-out and max price enforced) → option fill for the received quantity. The
              order engine checks its own token balances, so a venue cannot short-change you.
            </p>
          </Advanced>
        </Card>

        <Card title="What happens at expiry" className="lg:col-span-3">
          {p && offer && p.protectQty > 0n ? (
            <>
              <PayoffChart mode="protected" payoff={offer.payoff} qty={p.protectQty} premium={p.premium} entry={p.price} spot={p.ref?.price} />
              <p className="mt-3 text-sm text-mute">
                Solid line: your gold plus protection. Dashed line: gold alone.{" "}
                {offer.payoff[0] === "PutSpread"
                  ? `Losses are covered between $${f7(offer.payoff[1], 0)} and $${f7(offer.payoff[2], 0)}; below that the cover stops, which is why it costs less than full protection.`
                  : `Losses below $${f7(offer.payoff[1], 0)} are covered.`}{" "}
                Expires {ts(offer.expiry)} ({rel(offer.expiry)}).
              </p>
            </>
          ) : (
            <Empty>Enter an amount and choose a protection level to see the outcome.</Empty>
          )}
          {done && (
            <div className="mt-4 rounded-md border border-emerald-400/30 bg-emerald-400/5 p-3 text-sm">
              <div className="mb-2 text-emerald-300">
                Done: gold bought and protected in one transaction · <TxLink hash={done.hash} />
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <Stat label="Paid" value={f7(done.value.spent)} sub="TESTUSD for gold" />
                <Stat label="Received" value={f7(done.value.received, 4)} sub="TGOLD" />
                <Stat label="Protection" value={f7(done.value.premium)} sub={`TESTUSD · position #${String(done.value.option_position)}`} />
              </div>
              <p className="mt-2 text-mute">See it in your Portfolio.</p>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function OfferChoice({ o, selected, onSelect }: { o: Offer; selected: boolean; onSelect: () => void }) {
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
        Until {day(o.expiry)} · ${f7(o.premium_per_unit)} per oz of gold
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
