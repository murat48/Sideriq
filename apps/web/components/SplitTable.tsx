"use client";
import { S7, f7, fpx, usd2 } from "@/lib/format";
import { resultAt, worth, type Split } from "@/lib/gains";

const signed = (v: bigint) => (v > -S7 / 200n && v < S7 / 200n ? "$0" : v < 0n ? `−$${usd2(-v)}` : `+$${usd2(v)}`);

/** Four possible endings side by side: what the owner's asset gains or loses, after what the two pay each other. */
export function SplitTable({ t, name, you, unit, dp = 4 }: { t: Split; name: string; /** also shows how much of the asset the owner has at the end */ unit?: string; dp?: number; you: "owner" | "seller" }) {
  // the same steps up and down, so that neither side's large move looks bigger
  const part = t.from > t.floor ? t.from - t.floor : t.from / 20n;
  const small = t.gain_from > t.from ? t.gain_from - t.from : part;
  const rows = [t.from - 3n * part, t.from - part / 2n, t.from + small / 2n, t.from + 3n * part].filter((p, i, a) => p > 0n && a.indexOf(p) === i);
  return (
    <table className="mt-3 w-full tabular-nums [&_td]:border-paper/15 [&_td]:py-2.5 [&_th]:border-paper/15 [&_th]:!text-slab-mute">
      <thead><tr><th className="text-left">{unit ? "Ends at" : `${name} ends at`}</th><th className="num">{you === "owner" ? "You" : "Owner"}</th>{unit && <th className="num">Your {unit}</th>}<th className="num">{you === "seller" ? "You" : "Other side"}</th></tr></thead>
      <tbody>
        {rows.map((p) => {
          const r = resultAt(t, p);
          const owner = worth(t.qty, p - t.from) + r.toOwner - r.toSeller, seller = r.toSeller - r.toOwner;
          const cls = (v: bigint, mine: boolean) => `num ${mine ? "text-lg font-semibold" : ""} ${v > S7 / 200n ? "text-guard" : ""}`;
          return (
            <tr key={String(p)}>
              <td>${fpx(p)}</td>
              <td className={cls(owner, you === "owner")}>{signed(owner)}</td>
              {unit && <td className="num text-sm">{f7(t.qty - (r.toSeller * S7) / p, dp)}</td>}
              <td className={cls(seller, you === "seller")}>{signed(seller)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
