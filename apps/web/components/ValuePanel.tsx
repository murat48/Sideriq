"use client";
import { f7, fpx } from "@/lib/format";
import { atLeast, worthText, type Terms } from "@/lib/guarantee";
import type { Product } from "@/lib/products";

const S7 = 10_000_000n;

/**
 * What the purchase is worth on the guarantee's date: the least it can be, then the same-size
 * fall, no change and rise. Where the guarantee pays, its part of the value is shown apart.
 * The total paid stays next to it, so nobody has to guess what the amounts compare to.
 */
export function ValuePanel({ product, terms, qty, own, paid, spot, when, note }: {
  product: Product;
  terms: Pick<Terms, "payoff">;
  qty: bigint; // units guaranteed
  own: bigint; // units bought
  paid: bigint; // everything paid, guarantee included
  spot: bigint | null;
  when: string;
  note?: React.ReactNode;
}) {
  const strike = terms.payoff[1];
  // the euro moves far less than metals
  const step = product.id === "TEUR" ? 3n : 10n;
  const cases = spot
    ? ([[`falls ${step}%`, -step], ["stays the same", 0n], [`rises ${step}%`, step]] as const).map(([name, d]) => {
        const x = (spot * (100n + d)) / 100n;
        return { name, x, metal: (own * x) / S7, pays: x < strike ? (qty * (strike - x)) / S7 : 0n };
      })
    : [];
  const top = cases.reduce((a, c) => (c.metal + c.pays > a ? c.metal + c.pays : a), 1n);
  const pct = (v: bigint) => `${Number((v * 1000n) / top) / 10}%`;

  return (
    <section className="rounded-xl bg-slab p-5 text-paper sm:p-6" aria-label={`What your ${product.noun} is worth on ${when}`}>
      <p className="text-base text-slab-mute">On {when}, your {product.noun} is worth</p>
      <div className="display mt-2 text-3xl tabular-nums text-guard sm:text-4xl">at least ${worthText(atLeast(terms, qty))}</div>
      <p className="mt-2 text-sm text-slab-mute">
        whatever the price does. You pay <span className="font-semibold tabular-nums text-paper">${f7(paid)}</span> today, guarantee included.
      </p>
      {cases.length > 0 && (
        <ul className="mt-6 space-y-4">
          {cases.map((c) => (
            <li key={c.name}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm text-slab-mute">If {product.noun} {c.name}</span>
                <span className="text-lg font-semibold tabular-nums">${f7(c.metal + c.pays, 0)}</span>
              </div>
              <div className="mt-1.5 flex h-2.5 overflow-hidden rounded-full bg-[#1e322d]" aria-hidden>
                <div style={{ width: pct(c.metal), background: product.glow }} />
                <div className="bg-guard" style={{ width: pct(c.pays) }} />
              </div>
              {c.pays > 0n && (
                <p className="mt-1 text-sm tabular-nums text-slab-mute">
                  ${f7(c.metal, 0)} in {product.noun}, and the guarantee pays you <span className="font-semibold text-guard">${f7(c.pays, 0)}</span>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-5 border-t border-slab-line pt-4 text-sm text-slab-mute">
        <span className="font-semibold text-paper">Who pays?</span> The seller of the guarantee. They earn its cost, and the full ${worthText(atLeast(terms, qty))} is locked in the contract
        before your purchase goes through.
      </p>
      <p className="mt-3 text-sm text-slab-mute">
        A rise is all yours, with no upper limit.{spot ? ` ${product.name} is at $${fpx(spot)} now.` : ""}{note && <> {note}</>}
      </p>
    </section>
  );
}
