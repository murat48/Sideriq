"use client";
import { useState } from "react";
import { Addr, Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Stat, TxLink, TxStatus, useAsync, useTx } from "@/components/ui";
import { PayoffChart } from "@/components/PayoffChart";
import { D, VENUES } from "@/lib/config";
import { f7, maxPayoutPerUnit, payoffLabel, rel, safeP7, ts } from "@/lib/format";
import { allOffers, ammQuote, quoteFill, spotPrice } from "@/lib/protocol";
import { addr, enumVal, i128, struct, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";

const S7 = 10_000_000n;

/**
 * Universal Protected Order: one Stellar transaction escrows funds, buys the
 * RWA on the spot venue (limit + min-out enforced) and buys a fully
 * collateralized put / put spread for the acquired quantity. If either leg
 * fails its constraints the whole transaction reverts; nothing is half-done.
 */
export default function Protected() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const [spend, setSpend] = useState("1000");
  const [limit, setLimit] = useState("4000");
  const [slip, setSlip] = useState("1.0");
  const [offerId, setOfferId] = useState<string>("");
  const [venue, setVenue] = useState<string>(VENUES[0]?.adapter ?? D.test_amm);
  const [done, setDone] = useState<{ hash: string; value: Record<string, bigint> } | null>(null);

  const offers = useAsync(allOffers, [], 30_000);
  const now = Date.now() / 1000;
  const open = (offers.data ?? []).filter((o) => o.status[0] === "Open" && Number(o.valid_until) > now + 60 && o.qty_filled < o.qty_total && !o.designated_buyer);
  const offer = open.find((o) => String(o.id) === offerId) ?? open[0] ?? null;

  const amt = safeP7(spend);
  const lim = safeP7(limit);
  const plan = useAsync(async () => {
    if (!amt || !offer) return null;
    const out = await ammQuote(D.testusd, D.tgold, amt, venue);
    const bps = BigInt(Math.round(Number(slip) * 100) || 0);
    const minOut = (out * (10_000n - bps)) / 10_000n;
    const remaining = offer.qty_total - offer.qty_filled;
    const protectQty = minOut < remaining ? minOut : remaining;
    const [premium, fee] = protectQty > 0n ? await quoteFill(offer.id, protectQty) : [0n, 0n];
    const ref = await spotPrice("TGOLD").catch(() => null);
    return { out, minOut, protectQty, premium, fee, ref, price: out > 0n ? (amt * S7) / out : 0n };
  }, [spend, slip, offer?.id, venue]);

  async function go() {
    const p = plan.data;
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
    const r = await tx.run((st) => act(D.order_engine, "protected_buy", [addr(w.actor!), sym("TGOLD"), terms, addr(venue), u64(offer.id), deadline], st));
    if (r) {
      setDone({ hash: r.hash, value: r.value as Record<string, bigint> });
      offers.refresh();
    }
  }

  const p = plan.data;
  return (
    <>
      <PageHeader
        title="Universal Protected Order"
        sub="Buy tokenized gold and its downside protection atomically: escrow → spot swap (limit & min-out enforced) → put/put-spread fill for the received quantity, in one Stellar transaction. If any constraint fails, everything reverts."
        right={w.actAs === "smart" ? <Badge tone="ok">authorized by ML-DSA-65</Badge> : <Badge tone="mute">authorized by {w.walletName ?? "wallet"} (Ed25519)</Badge>}
      />
      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="Order" className="lg:col-span-2">
          <div className="space-y-3">
            <Field label="Spend on spot leg (TESTUSD)">
              <Input value={spend} onChange={(e) => setSpend(e.target.value)} />
            </Field>
            <Field label="Max price per TGOLD (limit)">
              <Input value={limit} onChange={(e) => setLimit(e.target.value)} />
            </Field>
            <Field label="Max slippage vs quote (%)">
              <Input value={slip} onChange={(e) => setSlip(e.target.value)} />
            </Field>
            <Field label="Spot venue" hint={VENUES.find((v) => v.adapter === venue)?.note}>
              <Select value={venue} onChange={(e) => setVenue(e.target.value)}>
                {VENUES.map((v) => (
                  <option key={v.key} value={v.adapter}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Protection (offer)">
              {open.length === 0 ? (
                <Empty>No open public offers.</Empty>
              ) : (
                <Select value={offer ? String(offer.id) : ""} onChange={(e) => setOfferId(e.target.value)}>
                  {open.map((o) => (
                    <option key={String(o.id)} value={String(o.id)}>
                      #{String(o.id)} · {payoffLabel(o.payoff)} · {f7(o.premium_per_unit)}/unit · exp {ts(o.expiry)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          {p && offer && (
            <div className="mt-4 space-y-1 rounded-md border border-line bg-ink/50 p-3 text-sm">
              <Row k="Spot quote" v={`${f7(p.out, 4)} TGOLD @ ${f7(p.price)}`} />
              <Row k="Min TGOLD out" v={f7(p.minOut, 4)} />
              <Row k="Protected quantity" v={f7(p.protectQty, 4)} />
              <Row k="Premium (incl. fee)" v={`${f7(p.premium, 4)} TESTUSD`} />
              <Row k="Max protection payout" v={`${f7((p.protectQty * maxPayoutPerUnit(offer.payoff)) / S7)} TESTUSD`} />
              <Row k="Escrow (spend + max premium)" v={`${f7(amt! + p.premium)} TESTUSD`} />
              <Row k="Oracle reference (info)" v={p.ref ? f7(p.ref.price) : <span className="text-amber-300">stale: settlement waits for fresh feeds</span>} />
              {lim && p.price > lim && <p className="pt-1 text-amber-300">Quote is above your limit; the order would revert.</p>}
            </div>
          )}
          {plan.error && <p className="mt-2 text-sm text-rose-300">{plan.error}</p>}
          <div className="mt-4">
            <Button onClick={go} disabled={!w.actor || !p || !offer || tx.busy}>
              {w.address ? "Execute protected buy" : "Connect wallet"}
            </Button>
          </div>
          <TxStatus s={tx} />
        </Card>

        <Card title="Outcome at expiry" className="lg:col-span-3">
          {p && offer && p.protectQty > 0n ? (
            <>
              <PayoffChart mode="protected" payoff={offer.payoff} qty={p.protectQty} premium={p.premium} entry={p.price} spot={p.ref?.price} />
              <p className="mt-3 text-sm text-mute">
                {offer.payoff[0] === "PutSpread"
                  ? `Losses are covered between ${f7(offer.payoff[1], 0)} and ${f7(offer.payoff[2], 0)}. Below ${f7(offer.payoff[2], 0)} the cover is capped and losses resume; that cap is what makes the premium lower than a plain put.`
                  : `Losses below ${f7(offer.payoff[1], 0)} are covered on the protected quantity.`}{" "}
                Expiry {ts(offer.expiry)} ({rel(offer.expiry)}). Writer <Addr a={offer.writer} />.
              </p>
            </>
          ) : (
            <Empty>Enter an amount and choose an offer to preview the protected payoff.</Empty>
          )}
          {done && (
            <div className="mt-4 rounded-md border border-emerald-400/30 bg-emerald-400/5 p-3 text-sm">
              <div className="mb-1 text-emerald-300">
                Executed atomically · <TxLink hash={done.hash} />
              </div>
              <div className="grid gap-2 sm:grid-cols-4">
                <Stat label="Spent" value={f7(done.value.spent)} />
                <Stat label="Received TGOLD" value={f7(done.value.received, 4)} />
                <Stat label="Premium" value={f7(done.value.premium)} />
                <Stat label="Option position" value={`#${String(done.value.option_position)}`} />
              </div>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-mute">{k}</span>
      <span className="font-mono">{v}</span>
    </div>
  );
}
