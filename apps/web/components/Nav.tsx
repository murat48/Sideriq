"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWallet } from "@/lib/wallet";
import { Badge, Button } from "./ui";

const LINKS = [
  ["/", "Dashboard"],
  ["/trade", "Trade"],
  ["/options", "Options"],
  ["/protected", "Protected Orders"],
  ["/transfer", "Transfer"],
  ["/portfolio", "Portfolio"],
  ["/security", "Security"],
  ["/activity", "Activity"],
] as const;

export function Nav() {
  const path = usePathname();
  const w = useWallet();
  return (
    <nav className="border-b border-line bg-navy/80 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
        <Link href="/" className="flex items-center gap-2">
          <span className="text-lg font-bold tracking-[0.25em] text-white">SIDERIQ</span>
          <Badge tone="testnet">testnet</Badge>
        </Link>
        <div className="flex flex-1 flex-wrap gap-1">
          {LINKS.map(([href, label]) => {
            const active = href === "/" ? path === "/" : path.startsWith(href);
            return (
              <Link key={href} href={href} className={`rounded-md px-2.5 py-1 text-sm ${active ? "bg-ice/10 text-ice" : "text-mute hover:text-white"}`}>
                {label}
              </Link>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          {w.smart && (
            <select
              value={w.actAs}
              onChange={(e) => w.setActAs(e.target.value as "wallet" | "smart")}
              className="rounded-md border border-line bg-ink px-2 py-1 text-xs text-ice"
              title="Which account acts in trading flows"
            >
              <option value="wallet">Act as: {w.walletName ?? "wallet"} account</option>
              <option value="smart">Act as: ML-DSA smart account</option>
            </select>
          )}
          {w.address ? (
            <button
              onClick={w.disconnect}
              className="rounded-md border border-line px-2 py-1 font-mono text-xs text-ice hover:border-ice"
              title={`${w.walletName ?? "Wallet"}: ${w.address}. Click to disconnect.`}
            >
              {w.walletName ? `${w.walletName} · ` : ""}
              {w.address.slice(0, 5)}…{w.address.slice(-4)}
            </button>
          ) : (
            <Button onClick={w.connect} disabled={w.connecting}>
              {w.connecting ? "Connecting…" : "Connect wallet"}
            </Button>
          )}
        </div>
      </div>
      {w.error && <div className="bg-rose-500/10 px-4 py-1.5 text-center text-xs text-rose-300">{w.error}</div>}
    </nav>
  );
}
