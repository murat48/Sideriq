"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { f7, fpx, intrinsic, type PayoffNative } from "@/lib/format";
import type { Product } from "@/lib/products";

const S7 = 10_000_000n;
const GUARD = "#56d8b7", MUTE = "#a5bab4", LINE = "#35504a";
const money = (v: bigint) => (v > 0n ? "+" : v < 0n ? "\u2212" : "") + f7(v < 0n ? -v : v);

/**
 * The outcome panel: move the price at expiry and read the result.
 *  - "option": long option P&L = qty * intrinsic - premium.
 *  - "protected": spot P&L (own * (price - entry)) + option P&L, next to the spot P&L alone.
 *    A fall, no change and a rise of the same size are always shown side by side.
 */
export function PayoffChart({
  product,
  payoff,
  qty,
  own = qty,
  premium,
  entry,
  spot,
  when,
  mode = "option",
  note,
}: {
  product: Pick<Product, "id" | "noun" | "glow">;
  payoff: PayoffNative;
  qty: bigint; // units guaranteed
  own?: bigint; // units bought, when more than the guaranteed ones
  premium: bigint;
  entry?: bigint; // price per unit paid on the spot leg (protected mode)
  spot?: bigint | null;
  when: string;
  mode?: "option" | "protected";
  note?: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const high = payoff[1];
  const low = payoff[0] === "PutSpread" ? payoff[2] : null;
  const width = low !== null ? high - low : (high * 25n) / 100n;
  const top = [high, spot ?? 0n, entry ?? 0n].reduce((a, b) => (b > a ? b : a));
  const lo = (low ?? high - width) - (low !== null ? (width * 9n) / 10n : 0n);
  const hi = top + width;

  // same-size moves both ways from today's price; the euro and the bond token move far less than metals
  const step = product.id === "TBOND" ? 1n : product.id === "TEUR" ? 3n : 10n;
  const base = spot ?? entry ?? null;
  const cases = mode === "protected" && base
    ? ([["Falls", -step], ["Stays the same", 0n], ["Rises", step]] as const).map(([name, d]) => ({ name: d === 0n ? name : `${name} ${step}%`, x: (base * (100n + d)) / 100n }))
    : [];
  // position of the price marker as a share of the axis, so it survives product and quote changes
  const [pos, setPos] = useState<number | null>(null);
  const shareOf = (x: bigint) => Number(x - lo) / Number(hi - lo);
  const rest = shareOf(cases[2]?.x ?? (low !== null ? low + width / 4n : high - (width * 3n) / 10n));
  const share = pos ?? rest;
  const at = lo + BigInt(Math.round(Number(hi - lo) * share));

  const opt = (x: bigint) => (qty * intrinsic(payoff, x)) / S7 - premium;
  const alone = (x: bigint) => (entry ? (own * (x - entry)) / S7 : 0n);
  const result = (x: bigint) => (mode === "protected" ? alone(x) : 0n) + opt(x);

  // piecewise linear: the ends and the strikes are enough; the cover area needs the crossing, so it is sampled
  const pts = [lo, ...(low !== null ? [low] : []), high, hi];
  const fine = Array.from({ length: 161 }, (_, i) => lo + ((hi - lo) * BigInt(i)) / 160n);
  const all = [...pts.map(result), ...(mode === "protected" ? pts.map(alone) : []), 0n];
  let ymin = all.reduce((a, b) => (b < a ? b : a));
  let ymax = all.reduce((a, b) => (b > a ? b : a));
  if (ymax === ymin) ymax = ymin + S7;
  const pad = (ymax - ymin) / 12n + 1n;
  ymin -= pad;
  ymax += pad;
  const H = 230, T = 26, B = 26;
  const X = (x: bigint) => (Number(x - lo) / Number(hi - lo)) * W;
  const Y = (y: bigint) => H - B - (Number(y - ymin) / Number(ymax - ymin)) * (H - T - B);
  const line = (xs: bigint[], f: (x: bigint) => bigint) => xs.map((x, i) => `${i ? "L" : "M"}${X(x).toFixed(1)},${Y(f(x)).toFixed(1)}`).join("");
  const better = (x: bigint) => (result(x) > alone(x) ? result(x) : alone(x));
  const gap = line(fine, better) + line(fine.toReversed(), alone).replace("M", "L") + "Z";

  const r = result(at), a = alone(at);
  // lead with what the protection changes when it helps; the full result always stays next to it
  const saves = mode === "protected" && r > a;
  // price where the protected buy turns to profit (above the strike the option pays nothing)
  const even = mode === "protected" && entry && own > 0n ? entry + (premium * S7 + own - 1n) / own : null;
  const tone = (v: bigint) => (v < 0n ? "text-[#ff9d8a]" : "text-guard");

  return (
    <figure className="rounded-xl bg-slab p-5 text-paper sm:p-6" style={{ "--metal": product.glow } as CSSProperties}>
      <p className="text-base text-slab-mute">
        If {product.noun} is at <span className="font-semibold tabular-nums" style={{ color: product.glow }}>${fpx(at)}</span> on {when}
      </p>
      <div className="mt-3 min-h-[5.5rem]" aria-live="off">
        <div className={`display text-3xl tabular-nums sm:text-4xl ${tone(saves ? r - a : r)}`}>{money(saves ? r - a : r)}</div>
        <div className="mt-1 text-sm">
          {mode === "option" ? "from the price floor, after its cost" : saves ? "saved by the price floor, after its cost" : r < 0n ? "your result" : "your profit"}
        </div>
        {mode === "protected" && (
          <p className="mt-1 text-sm tabular-nums text-slab-mute">
            {saves
              ? <>Your result: <span className="font-semibold text-paper">{money(r)}</span> instead of {money(a)}</>
              : r > 0n ? <>After the ${f7(premium)} you paid for the price floor. The gain is yours, with no upper limit.</>
                : <>This includes the ${f7(premium)} you paid for the price floor.</>}
          </p>
        )}
      </div>

      {cases.length > 0 && (
        <div className="mt-4 grid grid-cols-3 gap-2">
          {cases.map((c) => {
            const v = result(c.x), on = Math.abs(shareOf(c.x) - share) < 0.004;
            return (
              <button
                key={c.name}
                type="button"
                aria-pressed={on}
                onClick={() => setPos(shareOf(c.x))}
                className={`rounded-lg border px-2.5 py-2 text-left sm:px-3 ${on ? "border-guard" : "border-[#35504a] hover:border-slab-mute"}`}
              >
                <span className="block text-xs text-slab-mute sm:text-sm">{c.name}</span>
                <span className={`block font-semibold tabular-nums ${tone(v)}`}>{money(v)}</span>
                <span className="block text-xs tabular-nums text-slab-mute">{v > alone(c.x) ? `not ${money(alone(c.x))}` : `at $${fpx(c.x)}`}</span>
              </button>
            );
          })}
        </div>
      )}

      <div ref={box} className="mt-4">
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full" role="img" aria-label="Profit or loss at expiry against the price">
          <line x1={0} x2={W} y1={Y(0n)} y2={Y(0n)} stroke={LINE} />
          <text x={0} y={Y(0n) - 6} fill={MUTE} fontSize="12">no gain, no loss</text>
          {[low, high].map((s) => s !== null && (
            <g key={String(s)}>
              <line x1={X(s)} x2={X(s)} y1={T - 6} y2={H - B} stroke={GUARD} strokeDasharray="2 5" opacity={0.6} />
              <text x={X(s)} y={12} fill={GUARD} fontSize="12" textAnchor="middle">${fpx(s)}</text>
            </g>
          ))}
          {mode === "protected" && <path d={gap} fill={GUARD} opacity={0.16} />}
          {mode === "protected" && <path d={line([lo, hi], alone)} fill="none" stroke={MUTE} strokeDasharray="5 5" strokeWidth={1.5} />}
          <path d={line(pts, result)} fill="none" stroke={GUARD} strokeWidth={3} strokeLinejoin="round" />
          {spot && (
            <text x={X(spot)} y={H - 6} fill={MUTE} fontSize="12" textAnchor="middle">now ${fpx(spot)}</text>
          )}
          {spot && <line x1={X(spot)} x2={X(spot)} y1={H - B} y2={H - B + 6} stroke={MUTE} />}
          <line x1={X(at)} x2={X(at)} y1={T - 6} y2={H - B} stroke={product.glow} strokeWidth={1.5} />
          {mode === "protected" && <circle cx={X(at)} cy={Y(a)} r={4} fill="#12211e" stroke={MUTE} strokeWidth={2} />}
          <circle cx={X(at)} cy={Y(r)} r={6} fill={GUARD} stroke="#12211e" strokeWidth={2} />
        </svg>
        <input
          type="range"
          className="price-range"
          min={0}
          max={1000}
          value={Math.round(share * 1000)}
          onChange={(e) => {
            setPos(Number(e.target.value) / 1000);
          }}
          aria-label={`Price of ${product.noun} at expiry`}
          aria-valuetext={`$${fpx(at)}: result ${money(r)} TESTUSD${saves ? `, ${f7(r - a)} better than without protection` : ""}`}
        />
      </div>
      <figcaption className="mt-1 text-sm text-slab-mute">
        Drag to try a price. Amounts in TESTUSD.{mode === "protected" ? " Dashed: without the price floor." : ""}{even !== null && even >= high ? ` Above about $${fpx(even)} you are in profit.` : ""}{mode === "protected" && low !== null ? ` Below $${fpx(low)} the cover stops and losses grow again.` : ""}
        {note && <> {note}</>}
      </figcaption>
    </figure>
  );
}
