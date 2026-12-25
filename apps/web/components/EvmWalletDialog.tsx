"use client";
import { useEffect, useRef } from "react";
import { useEvmWallet } from "@/lib/evm";

/** Wallets always listed; the ones missing from this browser get an install link. */
const KNOWN = [
  { rdns: "io.metamask", name: "MetaMask", url: "https://metamask.io/download/" },
  { rdns: "app.phantom", name: "Phantom", url: "https://phantom.com/download" },
  { rdns: "io.rabby", name: "Rabby", url: "https://rabby.io/" },
];

const row = "flex w-full items-center gap-3 rounded-md border border-line px-3 py-2.5 text-left text-sm";

/** The list of Ethereum wallets, opened by every "Ethereum wallet" button. */
export function EvmWalletDialog() {
  const ev = useEvmWallet();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (ev.choosing && !d.open) d.showModal();
    if (!ev.choosing && d.open) d.close();
  }, [ev.choosing]);
  const missing = KNOWN.filter((k) => !ev.wallets.some((x) => x.rdns === k.rdns || x.rdns.startsWith(`${k.rdns}.`)));

  return (
    <dialog
      ref={ref}
      onClose={ev.closeChooser}
      onClick={(e) => e.target === ref.current && ev.closeChooser()}
      aria-labelledby="evm-wallets"
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-xl border border-line bg-panel p-0 text-fg backdrop:bg-black/40"
    >
      <div className="p-5">
        <div className="mb-1 flex items-center justify-between gap-3">
          <h2 id="evm-wallets" className="text-base font-semibold">Choose your Ethereum wallet</h2>
          <button onClick={ev.closeChooser} aria-label="Close" className="rounded-md px-2 py-1 text-mute hover:text-fg">
            ✕
          </button>
        </div>
        <p className="mb-4 text-xs text-mute">It controls a Stellar account made for you. Paying from Ethereum also needs a wallet that supports Arbitrum Sepolia.</p>
        <div className="space-y-2">
          {ev.wallets.map((x) => (
            <button key={x.rdns} onClick={() => ev.pick(x.rdns)} disabled={ev.connecting} className={`${row} bg-field font-medium hover:border-accent disabled:opacity-50`}>
              {x.icon ? (
                // eslint-disable-next-line @next/next/no-img-element -- a data: URI supplied by the wallet
                <img src={x.icon} alt="" className="h-6 w-6 rounded" />
              ) : (
                <span className="h-6 w-6 rounded bg-well" aria-hidden />
              )}
              <span className="flex-1">{x.name}</span>
              <span className="text-xs font-normal text-accent">Installed</span>
            </button>
          ))}
          {missing.map((k) => (
            <a key={k.rdns} href={k.url} target="_blank" rel="noreferrer" className={`${row} text-mute hover:text-fg`}>
              <span className="h-6 w-6 rounded bg-well" aria-hidden />
              <span className="flex-1">{k.name}</span>
              <span className="text-xs">Install ↗</span>
            </a>
          ))}
        </div>
        {ev.connecting && <p className="mt-3 text-xs text-mute">Confirm in your wallet…</p>}
        {ev.error && <p className="mt-3 break-words text-xs text-bad">{ev.error}</p>}
      </div>
    </dialog>
  );
}
