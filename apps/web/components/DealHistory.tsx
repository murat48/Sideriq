"use client";
import { useState } from "react";
import { Button, Card, Empty } from "./ui";
import { until } from "./ProtectMine";
import { S7, f7, fpx, usd2 } from "@/lib/format";
import { isEven, resultAt, splitAt, worth, type Deal } from "@/lib/gains";
import type { Product } from "@/lib/products";

const zero = (v: bigint) => v > -S7 / 200n && v < S7 / 200n;
const signed = (v: bigint) => (zero(v) ? "$0.00" : v < 0n ? `−$${usd2(-v)}` : `+$${usd2(v)}`);
const color = (v: bigint) => (zero(v) ? "text-fg" : v < 0n ? "text-bad" : "text-ok");
const sum = (a: bigint[]) => a.reduce((x, y) => x + y, 0n);

/** What the deal means in dollars at `price`: for the owner with the change of the gold itself, for the other side only the deal. */
function result(d: Deal, owns: boolean, price: bigint, settled: boolean) {
  const r = settled ? { toOwner: d.to_owner, toSeller: worth(d.to_seller, price) } : resultAt(splitAt(d.terms, d.start_price), price);
  const alone = worth(d.terms.qty, price) - worth(d.terms.qty, d.start_price);
  return owns ? { mine: alone + r.toOwner - r.toSeller, alone } : { mine: r.toSeller - r.toOwner, alone: null };
}

/** This account's running and finished deals in one product, and what they brought in total. */
export function DealHistory({ product: P, deals, who, spot }: { product: Product; deals: Deal[] | null; who: string | null; spot: bigint | null }) {
  const [all, setAll] = useState(false);
  if (!who || !deals) return null;
  const mine = deals.filter((d) => d.terms.instrument === P.id && (d.owner === who || d.seller === who) && ["Active", "Settled", "Voided"].includes(d.status[0])).reverse();
  const rows = mine.map((d) => {
    const owns = d.owner === who, st = d.status[0];
    const price = st === "Settled" ? d.settle_price : st === "Active" ? spot : null;
    return { d, owns, st, price, r: price ? result(d, owns, price, st === "Settled") : null };
  });
  const done = rows.filter((x) => x.st === "Settled");
  const total = sum(done.map((x) => x.r!.mine));
  const part = (owns: boolean) => done.filter((x) => x.owns === owns);
  const shown = all ? rows : rows.slice(0, 5);

  return (
    <Card title="Your results" className="mt-8">
      {rows.length === 0 ? <Empty>No deals with {P.noun} yet. When one ends, you see here what you gained or lost.</Empty> : (
        <>
          {done.length > 0 && (
            <div className="mb-5">
              <div className={`display text-4xl tabular-nums ${color(total)}`}>{signed(total)}</div>
              <p className="mt-1 text-base text-fg">{zero(total) ? "No gain and no loss" : total > 0n ? "Total gain" : "Total loss"} from {done.length} finished deal{done.length === 1 ? "" : "s"} with {P.noun}{P.fixture ? ", at a simulated price" : ""}.</p>
              {part(true).length > 0 && part(false).length > 0 && (
                <p className="mt-1 text-sm text-mute">With your {P.noun}: {signed(sum(part(true).map((x) => x.r!.mine)))} · with your dollars: {signed(sum(part(false).map((x) => x.r!.mine)))}</p>
              )}
            </div>
          )}
          <ul className="divide-y divide-line border-t border-line">
            {shown.map(({ d, owns, st, price, r }) => (
              <li key={String(d.id)} className="flex items-start justify-between gap-4 py-4">
                <div className="min-w-0">
                  <div className="font-medium tabular-nums text-fg">{owns ? "Your" : "You covered"} {f7(d.terms.qty, P.qtyDp)} {P.unit}, {isEven(d.terms) ? "half and half" : `loss limited to ${d.terms.loss_bps / 100}%`}</div>
                  <div className="mt-0.5 text-sm tabular-nums text-mute">
                    {until(d.terms.expiry, false)}{P.fixture ? `, ${until(d.terms.expiry, true)}` : ""} · {st === "Voided" ? "no valid price, both sides got everything back" : `$${fpx(d.start_price)} → ${price ? `$${fpx(price)}` : "no live price"}`}
                  </div>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <div className={`text-lg font-semibold ${r ? color(r.mine) : "text-fg"}`}>{r ? signed(r.mine) : st === "Voided" ? "$0.00" : "—"}</div>
                  <div className="text-sm text-mute">{st === "Active" ? (Number(d.terms.expiry) * 1000 < Date.now() ? "result is coming" : "if it ended now") : r?.alone != null ? `without the deal ${signed(r.alone)}` : ""}</div>
                </div>
              </li>
            ))}
          </ul>
          {shown.length < rows.length && <Button kind="ghost" onClick={() => setAll(true)}>Show all {rows.length}</Button>}
          <p className="mt-4 text-sm text-mute">
            {rows.some((x) => x.owns) && `For your ${P.noun}, the result is the change in its value from the start of the deal to its end, after what the two sides paid each other. `}Running deals are not in the total. Later purchases and sales are not counted.
          </p>
        </>
      )}
    </Card>
  );
}
