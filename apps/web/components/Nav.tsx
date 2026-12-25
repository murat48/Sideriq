"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useWallet, type ActAs } from "@/lib/wallet";
import { useEvmWallet } from "@/lib/evm";
import { Badge, Button } from "./ui";

const LINKS = [
  ["/protected", "Buy"],
  ["/sell", "Sell"],
  ["/portfolio", "My gold"],
] as const;

// the two technologies come first; the rest is for people who want every setting or the evidence
const MORE = [
  ["/transfer", "LayerZero: buy from Ethereum", "Order from Arbitrum with an Ethereum wallet"],
  ["/security", "ML-DSA-65: post-quantum signatures", "A Stellar smart account you control"],
  ["/options", "All options", "Every offer, and write your own"],
  ["/trade", "Spot trading", "Market, limit and stop orders"],
  ["/system", "System & evidence", "Contracts, oracle guard, proofs"],
  ["/activity", "Activity", "Recent on-chain events"],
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
        className={`rounded-md px-2.5 py-1.5 text-sm font-medium ${active || open ? "bg-well text-fg" : "text-mute hover:text-fg"}`}
      >
        Technology ▾
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 w-72 rounded-lg border border-line bg-field p-1 shadow-lg md:left-0 md:right-auto">
          {MORE.map(([href, label, sub]) => (
            <Link key={href} href={href} className="block rounded-md px-3 py-2 hover:bg-accent/10">
              <div className="text-sm text-fg">{label}</div>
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
    <nav className="border-b border-line bg-panel backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 md:gap-x-7 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2">
          <Mark />
          <span className="display text-xl text-fg">Sideriq</span>
          <span className="hidden sm:block"><Badge tone="mute">Testnet</Badge></span>
        </Link>
        <div className="order-3 -mx-2.5 flex w-full gap-1 md:order-none md:mx-0 md:w-auto md:flex-1">
          {LINKS.map(([href, label]) => {
            const active = path.startsWith(href);
            return (
              <Link key={href} href={href} className={`rounded-md px-2.5 py-1.5 text-sm font-medium ${active ? "bg-well text-fg" : "text-mute hover:text-fg"}`}>
                {label}
              </Link>
            );
          })}
          <More path={path} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ActAsPicker />
          <Wallets />
        </div>
      </div>
      {w.error && <div className="bg-bad/10 px-4 py-1.5 text-center text-xs text-bad">{w.error}</div>}
    </nav>
  );
}

/** A price that falls and meets the cover. */
function Mark() {
  return (
    <svg viewBox="0 0 28 20" className="h-5 w-7" aria-hidden>
      <path d="M2 3l10 12h14" fill="none" stroke="var(--color-accent)" strokeWidth="4.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Which Stellar account acts: the wallet's own, the ML-DSA smart account, or the account controlled by the Ethereum wallet. */
function ActAsPicker() {
  const w = useWallet();
  const ev = useEvmWallet();
  const evm = ev.stellarDeployed && ev.stellarAccount;
  const opts: [ActAs, string][] = [];
  if (w.address) opts.push(["wallet", `Act as: ${w.walletName ?? "wallet"} account`]);
  if (w.smart && !w.smartPending) opts.push(["smart", "Act as: ML-DSA account"]);
  if (evm) opts.push(["evm", `Act as: ${ev.label} account`]);
  if (opts.length === 0) return null;
  if (opts.length === 1) {
    if (opts[0][0] === "wallet") return null;
    if (opts[0][0] === "smart")
      return (
        <Link href="/security" className="rounded-md border border-accent/40 px-2 py-1 font-mono text-xs text-accent" title={`Your ML-DSA-65 account: ${w.smart!.account}`}>
          ML-DSA · {w.smart!.account.slice(0, 5)}…{w.smart!.account.slice(-4)}
        </Link>
      );
    return (
      <span className="rounded-md border border-accent/40 px-2 py-1 font-mono text-xs text-accent" title={`Stellar account controlled by your ${ev.label} key: ${ev.stellarAccount}`}>
        Stellar · {ev.stellarAccount!.slice(0, 5)}…{ev.stellarAccount!.slice(-4)}
      </span>
    );
  }
  return (
    <select
      value={w.actAs}
      onChange={(e) => w.setActAs(e.target.value as ActAs)}
      className="rounded-md border border-line bg-field px-2 py-1 text-xs text-accent"
      title="Which account acts in trading flows"
    >
      {opts.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

/** Two side-by-side wallet buttons: a Stellar wallet and an Ethereum wallet. Each opens a list and becomes a chip when connected. */
function Wallets() {
  const w = useWallet();
  const ev = useEvmWallet();
  const router = useRouter();
  const chip = "rounded-md border border-line px-2 py-1 font-mono text-xs text-accent hover:border-accent";
  return (
    <div className="flex items-center gap-2">
      {w.address ? (
        <button onClick={w.disconnect} className={chip} title={`${w.walletName ?? "Stellar wallet"}: ${w.address}. Click to disconnect.`}>
          {w.walletName ? `${w.walletName} · ` : ""}
          {w.address.slice(0, 5)}…{w.address.slice(-4)}
        </button>
      ) : (
        <Button kind={ev.address ? "ghost" : "primary"} onClick={w.connect} disabled={w.connecting}>
          {w.connecting ? "Connecting…" : "Stellar wallet"}
        </Button>
      )}
      {ev.address ? (
        <button onClick={ev.disconnect} className={chip} title={`${ev.name ?? "EVM wallet"} (Arbitrum Sepolia): ${ev.address}. Click to disconnect.`}>
          {ev.name ?? "EVM"} · {ev.address.slice(0, 6)}…{ev.address.slice(-4)}
        </button>
      ) : (
        <Button
          kind="ghost"
          disabled={ev.connecting}
          onClick={async () => {
            const r = await ev.choose();
            // without Arbitrum Sepolia the wallet cannot pay from Ethereum, but it can buy on Stellar
            if (r) router.push(r === "arbitrum" ? "/transfer" : "/protected");
          }}
        >
          {ev.connecting ? "Check your wallet…" : "Ethereum wallet"}
        </Button>
      )}
    </div>
  );
}
