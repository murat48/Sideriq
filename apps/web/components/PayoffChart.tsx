"use client";
import { f7, intrinsic, type PayoffNative } from "@/lib/format";

const S7 = 10_000_000n;

/**
 * P&L at expiry, in settlement units, against the expiry price.
 *  - "option": long option P&L = qty * intrinsic - premium.
 *  - "protected": spot P&L (qty * (spot - entry)) + option P&L.
 * The dashed line shows the unprotected spot P&L for comparison.
 */
export function PayoffChart({
  payoff,
  qty,
  premium,
  entry,
  spot,
  mode = "option",
}: {
  payoff: PayoffNative;
  qty: bigint;
  premium: bigint;
  entry?: bigint; // price per unit paid on the spot leg (protected mode)
  spot?: bigint | null;
  mode?: "option" | "protected";
}) {
  const W = 560, H = 220, P = 36;
  const k = payoff[1];
  const lo = (k * 60n) / 100n, hi = (k * 130n) / 100n;
  const N = 80;
  const xs = Array.from({ length: N + 1 }, (_, i) => lo + ((hi - lo) * BigInt(i)) / BigInt(N));
  const opt = (x: bigint) => (qty * intrinsic(payoff, x)) / S7 - premium;
  const spotPnl = (x: bigint) => (entry ? (qty * (x - entry)) / S7 : 0n);
  const ys = xs.map((x) => (mode === "protected" ? spotPnl(x) + opt(x) : opt(x)));
  const base = mode === "protected" ? xs.map(spotPnl) : null;
  const all = [...ys, ...(base ?? []), 0n];
  let ymin = all.reduce((a, b) => (b < a ? b : a));
  let ymax = all.reduce((a, b) => (b > a ? b : a));
  if (ymax === ymin) ymax = ymin + S7;
  const pad = (ymax - ymin) / 10n;
  ymin -= pad;
  ymax += pad;
  const X = (x: bigint) => P + (Number(x - lo) / Number(hi - lo)) * (W - 2 * P);
  const Y = (y: bigint) => H - P + (-(Number(y - ymin) / Number(ymax - ymin)) * (H - 2 * P));
  const path = (v: bigint[]) => v.map((y, i) => `${i ? "L" : "M"}${X(xs[i]).toFixed(1)},${Y(y).toFixed(1)}`).join(" ");
  const floor = ys.reduce((a, b) => (b < a ? b : a));
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Payoff at expiry">
        <line x1={P} x2={W - P} y1={Y(0n)} y2={Y(0n)} stroke="#1d2b4a" />
        {[payoff[1], payoff[0] === "PutSpread" ? payoff[2] : null].filter(Boolean).map((s) => (
          <g key={String(s)}>
            <line x1={X(s!)} x2={X(s!)} y1={P / 2} y2={H - P} stroke="#c9a95c" strokeDasharray="3 4" opacity={0.6} />
            <text x={X(s!)} y={P / 2 - 4} fill="#c9a95c" fontSize="10" textAnchor="middle">
              {f7(s!, 0)}
            </text>
          </g>
        ))}
        {spot && spot > lo && spot < hi && (
          <g>
            <line x1={X(spot)} x2={X(spot)} y1={P / 2} y2={H - P} stroke="#9fd3ff" opacity={0.5} />
            <text x={X(spot)} y={H - P + 26} fill="#9fd3ff" fontSize="10" textAnchor="middle">
              ref {f7(spot, 0)}
            </text>
          </g>
        )}
        {base && <path d={path(base)} fill="none" stroke="#7d8db0" strokeDasharray="5 4" strokeWidth={1.5} />}
        <path d={path(ys)} fill="none" stroke="#9fd3ff" strokeWidth={2.2} />
        <text x={P} y={H - P + 14} fill="#7d8db0" fontSize="10">
          {f7(lo, 0)}
        </text>
        <text x={W - P} y={H - P + 14} fill="#7d8db0" fontSize="10" textAnchor="end">
          {f7(hi, 0)}
        </text>
        <text x={4} y={Y(0n) - 4} fill="#7d8db0" fontSize="10">
          0
        </text>
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-4 text-xs text-mute">
        <span>
          <span className="text-ice">━</span> {mode === "protected" ? "protected P&L" : "option P&L"} at expiry (TESTUSD)
        </span>
        {base && <span>┅ unprotected spot P&L</span>}
        <span>worst case: {f7(floor)}</span>
      </figcaption>
    </figure>
  );
}
