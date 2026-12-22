"use client";
import { useEffect, useMemo, useState } from "react";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { PayoffChart } from "@/components/PayoffChart";
import { D } from "@/lib/config";
import { f7, fpx, maxPayoutPerUnit, payoffLabel, rel, safeP7, ts, type PayoffNative } from "@/lib/format";
import { allOffers, marketConfig, quoteFill, spotPrice, type Offer } from "@/lib/protocol";
import { addr, enumVal, i128, none, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { ProductPicker, useProduct, type Product } from "@/lib/products";

const S7 = 10_000_000n;

export default function Options() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const { product: P } = useProduct();
  const offers = useAsync(allOffers, [], 20_000);
  const ref = useAsync(() => spotPrice(P.id).catch(() => null), [P.id], 30_000);
  const cfg = useAsync(marketConfig, []);
  const [sel, setSel] = useState<bigint | null>(null);
  const [qty, setQty] = useState("0.1");

  const now = Date.now() / 1000;
  const open = (offers.data ?? []).filter((o) => o.status[0] === "Open" && Number(o.valid_until) > now && o.qty_filled < o.qty_total && o.instrument === P.id);
  const selected = open.find((o) => o.id === sel) ?? open[0] ?? null;
  const q = safeP7(qty);
  const quote = useAsync(async () => (selected && q && q > 0n ? quoteFill(selected.id, q).catch((e: Error) => e.message) : null), [selected?.id, qty]);

  async function fill() {
    if (!selected || !q || !w.actor || typeof quote.data === "string" || !quote.data) return;
    const [premium, fee] = quote.data;
    const r = await tx.run((st) =>
      act(D.options_market, "fill_offer", [addr(w.actor!), addr(w.actor!), u64(selected.id), i128(q), i128(premium + fee)], st),
    );
    if (r) offers.refresh();
  }

  return (
    <>
      <PageHeader
        title="Options: price protection for real-world assets"
        sub="Protect gold, silver or euro-fund tokens you already hold, or earn premiums by offering protection. Every payout is locked up front by the writer: no leverage, no margin, no liquidations."
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ProductPicker />
        <span className="text-xs text-mute">
          {P.blurb} Reference price: {ref.data ? `$${fpx(ref.data.price)}` : "…"} ({P.source}).
        </span>
      </div>
      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="Available protection" className="lg:col-span-3" right={<Button kind="ghost" onClick={offers.refresh}>Refresh</Button>}>
          {offers.error && <p className="text-sm text-rose-300">{offers.error}</p>}
          {open.length === 0 ? (
            <Empty>No protection offers for {P.id} are open right now. Writers can publish one below.</Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Protection</th>
                  <th className="num">Available ({P.unit})</th>
                  <th className="num">Price / {P.unit}</th>
                  <th className="num">Max payout / {P.unit}</th>
                  <th>Until</th>
                </tr>
              </thead>
              <tbody>
                {open.map((o) => (
                  <tr key={String(o.id)} onClick={() => setSel(o.id)} className={`cursor-pointer ${selected?.id === o.id ? "bg-ice/5" : "hover:bg-white/5"}`}>
                    <td>
                      {coverLabel(o.payoff)}
                      {o.designated_buyer && <Badge tone="warn">private</Badge>}
                    </td>
                    <td className="num">{f7(o.qty_total - o.qty_filled, P.qtyDp)}</td>
                    <td className="num">{fpx(o.premium_per_unit)}</td>
                    <td className="num">{fpx(maxPayoutPerUnit(o.payoff))}</td>
                    <td className="text-xs">
                      {day(o.expiry)} <span className="text-mute">({rel(o.expiry)})</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title="Buy protection" className="lg:col-span-2">
          {!selected ? (
            <Empty>Pick a protection level on the left.</Empty>
          ) : (
            <>
              <p className="text-sm text-white">{coverLabel(selected.payoff)}</p>
              <p className="text-xs text-mute">Until {ts(selected.expiry)}</p>
              <div className="mt-4">
                <Field label={`How much ${P.noun} to protect (${P.unit})`}>
                  <Input value={qty} onChange={(e) => setQty(e.target.value)} />
                </Field>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Stat label="You pay" value={typeof quote.data === "object" && quote.data ? f7(quote.data[0], 4) : "—"} sub="TESTUSD, once" />
                <Stat label="You can receive up to" value={q ? f7((q * maxPayoutPerUnit(selected.payoff)) / S7) : "—"} sub="TESTUSD, already locked" />
              </div>
              {typeof quote.data === "string" && <p className="mt-2 text-sm text-rose-300">{quote.data}</p>}
              {q && typeof quote.data === "object" && quote.data && (
                <div className="mt-4">
                  <PayoffChart payoff={selected.payoff} qty={q} premium={quote.data[0]} spot={ref.data?.price} />
                </div>
              )}
              <div className="mt-4 flex items-center gap-2">
                <Button onClick={w.canAct ? fill : w.connect} disabled={w.canAct ? !w.actor || tx.busy || typeof quote.data !== "object" || !quote.data : w.connecting}>
                  {w.canAct ? "Buy protection" : "Connect wallet"}
                </Button>
                {w.actAs === "smart" && <Badge tone="warn">smart-account policy must allow options_market.fill_offer</Badge>}
              </div>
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
      <Advanced title="For writers: earn premiums by offering protection">
        <WriteOffer key={P.id} product={P} refPrice={ref.data?.price ?? null} onDone={offers.refresh} />
      </Advanced>
    </>
  );
}

function coverLabel(p: PayoffNative) {
  return p[0] === "PutSpread" ? `Covers drops from $${fpx(p[1])} to $${fpx(p[2])}` : `Covers drops below $${fpx(p[1])}`;
}
const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function Info({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="rounded-md border border-line bg-ink/50 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wider text-mute">{k}</div>
      <div className="mt-0.5">{v}</div>
    </div>
  );
}

/** Plain decimal string (no thousands separators) for an input field. */
const dec = (v: bigint) => fpx(v).replace(/,/g, "");

function WriteOffer({ product: P, refPrice, onDone }: { product: Product; refPrice: bigint | null; onDone: () => void }) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const [kind, setKind] = useState<"Put" | "PutSpread">("PutSpread");
  const [k1, setK1] = useState("3900");
  const [k2, setK2] = useState("3500");
  const [qty, setQty] = useState("1");
  const [prem, setPrem] = useState("40");
  const [hours, setHours] = useState("24");
  // Defaults around the live reference price of the chosen product: strikes 2% and 10% below, premium about 1.1%.
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (!refPrice || seeded) return;
    setSeeded(true);
    setK1(dec((refPrice * 98n) / 100n));
    setK2(dec((refPrice * 90n) / 100n));
    setPrem(dec((refPrice * 11n) / 1000n));
  }, [refPrice, seeded]);

  const payoff = useMemo<PayoffNative | null>(() => {
    const a = safeP7(k1);
    const b = safeP7(k2);
    if (!a) return null;
    return kind === "Put" ? ["Put", a] : b ? ["PutSpread", a, b] : null;
  }, [kind, k1, k2]);
  const q = safeP7(qty);
  const collateral = payoff && q ? (q * maxPayoutPerUnit(payoff) + S7 - 1n) / S7 : null;

  async function create() {
    if (!payoff || !q || !w.actor) return;
    const p = safeP7(prem);
    if (!p) return;
    // Align expiry to the 5-minute oracle resolution.
    const now = Math.floor(Date.now() / 1000);
    const expiry = BigInt(Math.ceil((now + Number(hours) * 3600) / 300) * 300);
    const pv = payoff[0] === "Put" ? enumVal("Put", i128(payoff[1])) : enumVal("PutSpread", i128(payoff[1]), i128(payoff[2]));
    const r = await tx.run((st) =>
      act(D.options_market, "create_offer", [addr(w.actor!), sym(P.id), pv, i128(q), i128(p), u64(expiry), u64(expiry - 60n), none()], st),
    );
    if (r) onDone();
  }

  return (
    <Card title="Write a protection offer">
      <div className="grid gap-3 md:grid-cols-6">
        <Field label="Payoff">
          <Select value={kind} onChange={(e) => setKind(e.target.value as "Put" | "PutSpread")}>
            <option value="PutSpread">Put spread</option>
            <option value="Put">Put</option>
          </Select>
        </Field>
        <Field label={kind === "Put" ? "Strike" : "Upper strike"}>
          <Input value={k1} onChange={(e) => setK1(e.target.value)} />
        </Field>
        {kind === "PutSpread" && (
          <Field label="Lower strike">
            <Input value={k2} onChange={(e) => setK2(e.target.value)} />
          </Field>
        )}
        <Field label={`Quantity (${P.id})`}>
          <Input value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label="Premium / unit">
          <Input value={prem} onChange={(e) => setPrem(e.target.value)} />
        </Field>
        <Field label="Expiry (hours)">
          <Input value={hours} onChange={(e) => setHours(e.target.value)} />
        </Field>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <Button onClick={create} disabled={!w.actor || !collateral || tx.busy}>
          Lock {collateral ? f7(collateral) : "—"} TESTUSD & publish offer
        </Button>
        <span className="text-xs text-mute">
          Collateral = qty × max payout, rounded up. It is locked in the market contract and can only go to the buyer&apos;s payout or back to you.
        </span>
      </div>
      <TxStatus s={tx} />
    </Card>
  );
}
