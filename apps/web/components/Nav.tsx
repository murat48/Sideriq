"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useWallet } from "@/lib/wallet";
import { Badge, Button } from "./ui";

const LINKS = [
  ["/protected", "Buy & Protect"],
  ["/options", "Options"],
  ["/portfolio", "Portfolio"],
] as const;

const MORE = [
  ["/transfer", "Cross-chain", "Order from Arbitrum Sepolia via LayerZero"],
  ["/security", "Account security", "ML-DSA-65 smart account"],
  ["/trade", "Spot trading", "Limit and stop-loss orders"],
  ["/activity", "Activity", "Recent on-chain events"],
  ["/system", "System & evidence", "Contracts, oracle guard, proofs"],
] as const;

function More({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const active = MORE.some(([href]) => path.startsWith(href));
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`rounded-md px-2.5 py-1 text-sm ${active || open ? "bg-ice/10 text-ice" : "text-mute hover:text-white"}`}
      >
        More ▾
      </button>
      {open && (
        <div className="absolute left-0 z-20 mt-2 w-64 rounded-lg border border-line bg-panel p-1 shadow-xl">
          {MORE.map(([href, label, sub]) => (
            <Link key={href} href={href} className="block rounded-md px-3 py-2 hover:bg-ice/10">
              <div className="text-sm text-white">{label}</div>
              <div className="text-xs text-mute">{sub}</div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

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
            const active = path.startsWith(href);
            return (
              <Link key={href} href={href} className={`rounded-md px-2.5 py-1 text-sm ${active ? "bg-ice/10 text-ice" : "text-mute hover:text-white"}`}>
                {label}
              </Link>
            );
          })}
          <More path={path} />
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
              <option value="smart">Act as: smart account</option>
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
