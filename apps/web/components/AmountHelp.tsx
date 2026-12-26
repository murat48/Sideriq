"use client";
import type { ReactNode } from "react";
import { Chip } from "./Choices";
import { D } from "@/lib/config";
import { evmSpendLimit } from "@/lib/evmAccount";
import { f7 } from "@/lib/format";
import { useWallet } from "@/lib/wallet";
import { useAsync } from "./ui";

/** An amount as the user would type it: cut to `dp` decimals, no separators, no trailing zeros. */
export const typed = (v: bigint, dp = 7) => {
  const s = f7(v, dp).replace(/,/g, "");
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
};
export const least = (...v: bigint[]) => {
  const m = v.reduce((a, b) => (b < a ? b : a));
  return m > 0n ? m : 0n;
};

/** Under an amount field: what the account has, what that is enough for, and quick choices up to the most possible. */
export function AmountHelp({ room, dp = 7, value, onPick, shares = true, children }: {
  /** the most that can be entered now; null while unknown (no wallet, still loading) */
  room: bigint | null;
  dp?: number;
  value: string;
  onPick: (v: string) => void;
  /** false: only "Max", for fields with their own quick choices */
  shares?: boolean;
  children?: ReactNode;
}) {
  if (room === null) return null;
  const picks = (shares ? [["25%", 25n], ["50%", 50n], ["Max", 100n]] : [["Max", 100n]]) as [string, bigint][];
  return (
    <div className="mt-2">
      {children && <p className="mb-2 text-sm text-fg">{children}</p>}
      <div className="flex flex-wrap gap-2">
        {picks.map(([name, pct]) => {
          const v = typed((room * pct) / 100n, dp);
          return <Chip key={name} onClick={() => onPick(v)} active={v !== "0" && value === v} disabled={v === "0"}>{name}</Chip>;
        })}
      </div>
    </div>
  );
}

/** The most TESTUSD the acting account can send at once: its balance, and a smart account's own spending limits. */
export function useDollarRoom(usd: bigint | null) {
  const w = useWallet();
  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? evmSpendLimit(w.actor, D.testusd) : null), [w.actAs, w.actor, usd], 30_000);
  const limit = cap.data ? least(cap.data.perTx, cap.data.perDay - cap.data.spentToday) : null;
  return { limit, room: usd === null ? null : limit === null ? usd : least(usd, limit) };
}
