"use client";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { f7 } from "@/lib/format";
import type { PricePoint } from "@/lib/price";
import type { Product } from "@/lib/products";

export interface BuyPoint {
  t: number; // seconds
  price: number; // per unit, 7 decimals
}

const HOUR = 3600;
const when = (t: number) => new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const usd = (v: number, dp: number) => `$${f7(BigInt(Math.round(v)), dp)}`;

interface Props { product: Product; prices: PricePoint[]; buys: BuyPoint[]; loading: boolean }

export function PlanChart(p: Props) {
  if (p.prices.length + p.buys.length > 0) return <Chart {...p} />;
  return (
    <div role="status" className="flex h-[238px] items-center justify-center text-sm text-mute">
      {p.loading ? `Loading the ${p.product.noun} price chart…` : "The price history did not load. Trying again…"}
    </div>
  );
}

/** The market price as the line, and the account's purchases, if any, as dots at the price that was paid. */
function Chart({ product: P, prices, buys, loading }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(480);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const dp = P.priceDp;
  const H = 210, T = 26, B = 26, R = 56, L = 8;
  const end = Math.max(...prices.map((p) => p.t), ...buys.map((b) => b.t));
  const start = P.fixture ? Math.min(...prices.map((p) => p.t), ...buys.map((b) => b.t)) : Math.min(end - 22 * HOUR, ...buys.map((b) => b.t - 2 * HOUR));
  const line = prices.filter((p) => p.t >= start);
  const all = [...line.map((p) => p.price), ...buys.map((b) => b.price)];
  const lo0 = Math.min(...all), hi0 = Math.max(...all);
  // never less than 1.5% from bottom to top, so tiny moves do not look like big ones
  const span = Math.max((hi0 - lo0) * 1.3, hi0 * 0.015);
  const lo = (lo0 + hi0) / 2 - span / 2;
  const X = (t: number) => L + ((t - start) / (end - start || 1)) * (W - L - R);
  const Y = (v: number) => H - B - ((v - lo) / span) * (H - T - B);

  // hours nobody recorded stay empty instead of being joined by a line
  const parts: PricePoint[][] = [];
  for (const p of line) {
    const last = parts.at(-1);
    if (last && p.t - last.at(-1)!.t <= (P.fixture ? 90 : 3 * HOUR)) last.push(p);
    else parts.push([p]);
  }
  const marks = [...line.map((p) => ({ ...p, buy: false })), ...buys.map((b) => ({ ...b, buy: true }))].sort((a, b) => a.t - b.t);
  const at = hover !== null ? marks[Math.min(hover, marks.length - 1)] : null;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    // a purchase wins over a price at about the same place
    marks.forEach((m, i) => {
      if (Math.abs(X(m.t) - x) - (m.buy ? 8 : 0) < Math.abs(X(marks[best].t) - x) - (marks[best].buy ? 8 : 0)) best = i;
    });
    setHover(best);
  };
  const now = line.at(-1);
  const lastBuy = buys.at(-1);
  const grid = [0.1, 0.5, 0.9].map((f) => lo + span * f);
  const buyLabelRight = !!lastBuy && X(lastBuy.t) < (W - R) / 2;

  return (
    <figure>
      <figcaption className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-mute">
        <span className="flex items-center gap-2"><svg width="18" height="8" aria-hidden><line x1="0" x2="18" y1="4" y2="4" stroke={P.tint} strokeWidth="2" /></svg>{P.name} price{P.fixture && " (simulated)"}</span>
        {buys.length > 0 && <span className="flex items-center gap-2"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="5" className="fill-fg" /></svg>You bought</span>}
        {line.length < 2 && !loading && <span role="status">The price history did not load. Trying again…</span>}
      </figcaption>
      <div ref={box} className="relative mt-2">
        <svg
          width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full touch-pan-y" role="img" tabIndex={0}
          aria-label={`${P.name} price per ${P.unit} since ${when(start)}${now ? `, now ${usd(now.price, dp)}` : ""}. ${lastBuy ? `${buys.length} purchase${buys.length === 1 ? "" : "s"}, the last at ${usd(lastBuy.price, dp)}.` : "No purchases."} Arrow keys move along the points.`}
          onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
            if (!d) return;
            e.preventDefault();
            setHover((h) => Math.max(0, Math.min(marks.length - 1, (h ?? marks.length - 1) + d)));
          }}
        >
          {grid.map((g) => (
            <g key={g}>
              <line x1={L} x2={W - R} y1={Y(g)} y2={Y(g)} className="stroke-line" opacity={0.6} />
              <text x={W} y={Y(g) + 4} textAnchor="end" fontSize="12" className="fill-mute tabular-nums">{usd(g, P.id.startsWith("TGOLD") ? 0 : dp)}</text>
            </g>
          ))}
          <text x={L} y={H - 6} fontSize="12" className="fill-mute">{when(start)}</text>
          <text x={W - R} y={H - 6} fontSize="12" textAnchor="end" className="fill-mute">now</text>
          {parts.map((s) => s.length === 1
            ? <circle key={s[0].t} cx={X(s[0].t)} cy={Y(s[0].price)} r={2} fill={P.tint} />
            : <path key={s[0].t} d={s.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.price).toFixed(1)}`).join("")} fill="none" stroke={P.tint} strokeWidth={2} strokeLinejoin="round" />)}
          {at && <line x1={X(at.t)} x2={X(at.t)} y1={T - 8} y2={H - B} className="stroke-mute" strokeWidth={1} />}
          {buys.map((b, i) => <circle key={i} cx={X(b.t)} cy={Y(b.price)} r={6} className="fill-fg stroke-panel" strokeWidth={2} />)}
          {!at && lastBuy && (
            <text x={X(lastBuy.t) + (buyLabelRight ? 10 : 6)} y={Y(lastBuy.price) - 12} textAnchor={buyLabelRight ? "start" : "end"} fontSize="13" fontWeight="600" className="fill-fg tabular-nums">
              {usd(lastBuy.price, dp)}
            </text>
          )}
          {at && !at.buy && <circle cx={X(at.t)} cy={Y(at.price)} r={4} fill={P.tint} className="stroke-panel" strokeWidth={2} />}
        </svg>
        {at && (
          <div
            className="pointer-events-none absolute top-0 w-36 rounded-md bg-slab px-2.5 py-1.5 text-sm text-paper"
            style={{ left: X(at.t) > W / 2 ? Math.max(0, X(at.t) - 152) : X(at.t) + 8 }}
          >
            <span className="block font-semibold tabular-nums">{usd(at.price, dp)}</span>
            <span className="block text-slab-mute">{at.buy ? "You bought" : P.fixture ? "Simulated price" : "Market price"}</span>
            <span className="block text-slab-mute">{when(at.t)}</span>
          </div>
        )}
      </div>
      <div className="sr-only"><table>
        <caption>{P.name} prices and purchases</caption>
        <tbody>{marks.map((m, i) => <tr key={i}><td>{when(m.t)}</td><td>{m.buy ? "You bought at" : P.fixture ? "Simulated price" : "Market price"}</td><td>{usd(m.price, dp)}</td></tr>)}</tbody>
      </table></div>
    </figure>
  );
}
