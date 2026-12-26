"use client";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { expiryOn, nextExpiry } from "@sideriq/sdk";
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
  const { product: P } = useProduct(true);
  const offers = useAsync(allOffers, [], 20_000);
  const ref = useAsync(() => spotPrice(P.id).catch(() => null), [P.id], 30_000);
  const cfg = useAsync(marketConfig, []);
  const [sel, setSel] = useState<bigint | null>(null);
  const [qty, setQty] = useState("0.1");

  const now = Date.now() / 1000;
  const open = (offers.data ?? []).toReversed().filter((o) => o.status[0] === "Open" && Number(o.valid_until) > now && o.qty_filled < o.qty_total && o.instrument === P.id);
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
        sub="A market between users. One side pays a fee to be protected from a fall; the other earns that fee, takes the risk and locks the full payout first. SIDERIQ sets no prices and keeps 1% of the fee."
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ProductPicker />
        <span className="text-xs text-mute">
          {P.blurb} Reference price: {ref.data ? `$${fpx(ref.data.price)}` : "…"} ({P.source}).
        </span>
      </div>
      <div className="grid gap-4 lg:grid-cols-5 lg:items-start">
        <div className="min-w-0 space-y-4 lg:col-span-3">
        <Card title="Available protection" right={<Button kind="ghost" onClick={offers.refresh}>Refresh</Button>}>
          {offers.error && <p className="text-sm text-bad">{offers.error}</p>}
          {open.length === 0 ? (
            <Empty>{offers.data ? `No protection offers for ${P.id} are open right now. You can publish one below.` : offers.error ? "The offers could not be loaded." : "Loading offers…"}</Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Protection</th>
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
                      {coverLabel(o.payoff)}
                      {o.designated_buyer && <Badge tone="warn">private</Badge>}
                    </td>
                    <td>{o.writer === w.actor ? <Badge tone="ok">you</Badge> : o.writer === D.demo_writer ? <span className="text-mute">demo bot</span> : <Addr a={o.writer} n={4} />}</td>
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
        {selected && q && typeof quote.data === "object" && quote.data && (
          <PayoffChart product={P} payoff={selected.payoff} qty={q} premium={quote.data[0]} spot={ref.data?.price} when={day(selected.expiry)} />
        )}
        </div>

        <Card title="Buy protection" className="lg:col-span-2">
          {!selected ? (
            <Empty>Pick a protection level on the left.</Empty>
          ) : (
            <>
              <p className="text-sm text-fg">{coverLabel(selected.payoff)}</p>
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
              {typeof quote.data === "string" && <p className="mt-2 text-sm text-bad">{quote.data}</p>}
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
      <Suspense>
        <SellSection>
          <WriteOffer key={P.id} product={P} refPrice={ref.data?.price ?? null} feeBps={cfg.data?.[3] ?? 100} onDone={offers.refresh} />
        </SellSection>
      </Suspense>
    </>
  );
}

/** Collapsed, unless the user came to sell a floor (`?sell=1` from the home page). */
function SellSection({ children }: { children: ReactNode }) {
  const open = useSearchParams().has("sell");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView();
  }, [open]);
  return (
    <div ref={ref} className="scroll-mt-4">
      <Advanced title="Sell protection: set your own price and lock your own money" defaultOpen={open}>{children}</Advanced>
    </div>
  );
}

function coverLabel(p: PayoffNative) {
  return p[0] === "PutSpread" ? `Covers drops from $${fpx(p[1])} to $${fpx(p[2])}` : `Covers drops below $${fpx(p[1])}`;
}
const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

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

function WriteOffer({ product: P, refPrice, feeBps, onDone }: { product: Product; refPrice: bigint | null; feeBps: number; onDone: () => void }) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const [kind, setKind] = useState<"Put" | "PutSpread">("Put");
  const [k1, setK1] = useState("3900");
  const [k2, setK2] = useState("3500");
  const [qty, setQty] = useState("1");
  const [prem, setPrem] = useState("40");
  const [hours, setHours] = useState("168");
  // Defaults around the live reference price of the chosen product: strikes 5% and 10% below, premium about 0.5%, about a week
  // (auto-buy plans take full puts that end 4 to 11 days ahead).
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (!refPrice || seeded) return;
    setSeeded(true);
    setK1(dec((refPrice * 95n) / 100n));
    setK2(dec((refPrice * 90n) / 100n));
    setPrem(dec((refPrice * 5n) / 1000n));
  }, [refPrice, seeded]);
  useEffect(() => {
    const now = Math.floor(Date.now() / 1000);
    setHours(String(Math.floor((nextExpiry(now, 7) - now) / 3600)));
  }, []);

  const payoff = useMemo<PayoffNative | null>(() => {
    const a = safeP7(k1);
    const b = safeP7(k2);
    if (!a) return null;
    return kind === "Put" ? ["Put", a] : b ? ["PutSpread", a, b] : null;
  }, [kind, k1, k2]);
  const q = safeP7(qty);
  const p7 = safeP7(prem);
  const earn = p7 && q ? (((q * p7) / S7) * BigInt(10_000 - feeBps)) / 10_000n : null;
  const end = Math.floor(Date.now() / 1000) + Number(hours) * 3600;
  const shut = Number.isFinite(end) && new Date(expiryOn(end) * 1000).getUTCDate() !== new Date(end * 1000).getUTCDate();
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
    <Card title="Sell protection">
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
      {collateral !== null && earn !== null && (
        <p className="mt-4 text-sm text-fg">
          If all of it is sold you earn {f7(earn)} TESTUSD, after SIDERIQ&apos;s {feeBps / 100}%. If {P.noun} falls below ${payoff && fpx(payoff[1])} on the date you pay the difference: at worst you lose {f7(collateral > earn ? collateral - earn : 0n)} TESTUSD.
          What is already sold cannot be taken back before its date.
        </p>
      )}
      {shut && P.id !== "TBOND" && <p className="mt-2 text-sm text-warn">That day has no market prices (weekend or holiday), so the floor would be void. Choose another number of hours.</p>}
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
