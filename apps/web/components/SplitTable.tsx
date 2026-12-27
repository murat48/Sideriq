"use client";
import { S7, fpx, usd2 } from "@/lib/format";
import { resultAt, type GainTerms } from "@/lib/gains";

const signed = (v: bigint) => (v > -S7 / 200n && v < S7 / 200n ? "$0" : v < 0n ? `−$${usd2(-v)}` : `+$${usd2(v)}`);

/** Four possible endings side by side: what the owner's asset gains or loses from `from`, after what the two pay each other. */
export function SplitTable({ t, from, name, you }: { t: Pick<GainTerms, "qty" | "floor" | "low" | "gain_from" | "share_bps" | "max_gain">; from: bigint; name: string; you: "owner" | "seller" }) {
  // twice and half of the owner's part, so that every row shows something else
  const part = t.gain_from - t.floor;
  const rows = [t.floor - part, t.floor + part / 4n, t.gain_from - part / 4n, t.gain_from + part].filter((p) => p > 0n);
  return (
    <table className="mt-3 w-full tabular-nums [&_td]:border-paper/15 [&_td]:py-2.5 [&_th]:border-paper/15 [&_th]:!text-slab-mute">
      <thead><tr><th className="text-left">{name} ends at</th><th className="num">{you === "owner" ? "You" : "Owner"}</th><th className="num">{you === "seller" ? "You" : "Seller"}</th></tr></thead>
      <tbody>
        {rows.map((p) => {
          const r = resultAt(t, p);
          const owner = (t.qty * (p - from)) / S7 + r.toOwner - r.toSeller, seller = r.toSeller - r.toOwner;
          const cls = (v: bigint, mine: boolean) => `num ${mine ? "text-lg font-semibold" : ""} ${v > S7 / 200n ? "text-guard" : ""}`;
          return (
            <tr key={String(p)}>
              <td>${fpx(p)}</td>
              <td className={cls(owner, you === "owner")}>{signed(owner)}</td>
              <td className={cls(seller, you === "seller")}>{signed(seller)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
