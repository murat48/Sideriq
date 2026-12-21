"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Button, Card, TxLink, useAsync } from "@/components/ui";
import { f7, rel } from "@/lib/format";
import { accountStatus, addTrustlines, friendbot, requestTestUsd, TEST_ASSETS } from "@/lib/onboard";
import { spotPrice } from "@/lib/protocol";
import { useWallet } from "@/lib/wallet";

export default function Home() {
  const price = useAsync(() => spotPrice("TGOLD"), [], 60_000);

  return (
    <div className="space-y-8">
      <section className="grid items-center gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <h1 className="text-3xl font-semibold leading-tight text-white sm:text-4xl">
            Buy tokenized gold
            <br />
            <span className="text-ice">with protection built in.</span>
          </h1>
          <p className="mt-3 max-w-2xl text-mute">
            One click buys gold on a Stellar DEX and, in the same transaction, a fully collateralized put that pays you if the price
            falls. If any part fails, nothing happens: no half-filled orders, no leverage, no liquidations.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link href="/protected" className="rounded-md bg-ice px-4 py-2 text-sm font-medium text-ink hover:bg-white">
              Buy &amp; protect gold →
            </Link>
            <Link href="/system" className="rounded-md border border-line px-4 py-2 text-sm text-ice hover:border-ice/60">
              How it works
            </Link>
          </div>
        </div>
        <Card>
          <div className="text-xs uppercase tracking-wider text-mute">Gold price (XAU/USD)</div>
          <div className="mt-1 font-mono text-3xl text-white">
            {price.data ? `$${f7(price.data.price)}` : price.error ? "unavailable" : "…"}
          </div>
          <div className="mt-1 text-xs text-mute">
            {price.data
              ? `Reflector oracle · updated ${rel(price.data.timestamp)}`
              : price.error
                ? "No fresh oracle price right now (Reflector publishes gold on weekdays only)."
                : "Loading from the Reflector oracle…"}
          </div>
        </Card>
      </section>

      <GetStarted />

      <section className="grid gap-4 md:grid-cols-3">
        <Feature href="/protected" title="Buy & protect" text="Buy TGOLD and downside protection together, priced live from Soroswap and Aquarius." />
        <Feature href="/options" title="Options" text="Buy protection on gold you already hold, or earn premiums by writing fully collateralized offers." />
        <Feature href="/transfer" title="From another chain" text="Send an order with its funds from Arbitrum Sepolia; it executes on Stellar and reports back." />
      </section>
    </div>
  );
}

function Feature({ href, title, text }: { href: string; title: string; text: string }) {
  return (
    <Link href={href} className="rounded-xl border border-line bg-panel p-5 transition hover:border-ice/50">
      <div className="font-medium text-white">{title} →</div>
      <p className="mt-1 text-sm text-mute">{text}</p>
    </Link>
  );
}

function GetStarted() {
  const w = useWallet();
  const st = useAsync(async () => (w.address ? accountStatus(w.address) : null), [w.address], 15_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const s = st.data;

  async function step(name: string, f: () => Promise<unknown>) {
    setBusy(name);
    setErr(null);
    try {
      const r = await f();
      if (r && typeof r === "object" && "hash" in r) setLastTx(String((r as { hash: string }).hash));
      await st.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const connected = !!w.address;
  const funded = !!s?.exists && s.xlm >= 5;
  const trusted = !!s?.trust.TESTUSD && !!s?.trust.TGOLD;
  const hasUsd = (s?.testusd ?? 0) >= 100;
  const missing = TEST_ASSETS.filter((a) => (a.getCode() === "TESTUSD" ? !s?.trust.TESTUSD : !s?.trust.TGOLD));

  return (
    <Card title="Get started (testnet, about 2 minutes)">
      <ol className="space-y-3">
        <Step n={1} done={connected} title="Connect a Stellar wallet" text="Freighter, xBull, LOBSTR, Albedo and more. Switch the wallet to Testnet.">
          <Button onClick={w.connect} disabled={w.connecting}>
            {w.connecting ? "Connecting…" : "Connect wallet"}
          </Button>
        </Step>
        <Step n={2} done={funded} locked={!connected} title="Get free test XLM" text="Pays network fees. Comes from Stellar's testnet friendbot.">
          <Button onClick={() => step("xlm", () => friendbot(w.address!))} disabled={!!busy}>
            {busy === "xlm" ? "Funding…" : "Get test XLM"}
          </Button>
        </Step>
        <Step n={3} done={trusted} locked={!funded} title="Enable the test tokens" text="Adds TESTUSD (test dollars) and TGOLD (test gold) to your wallet. One signature.">
          <Button onClick={() => step("trust", () => addTrustlines(w.address!, w.sign, missing))} disabled={!!busy}>
            {busy === "trust" ? "Waiting for wallet…" : "Enable tokens"}
          </Button>
        </Step>
        <Step
          n={4}
          done={hasUsd}
          locked={!trusted}
          title="Get test dollars"
          text={s?.trust.TESTUSD ? `Balance: ${s.testusd.toLocaleString("en-US", { maximumFractionDigits: 2 })} TESTUSD (test token, no value).` : "5,000 TESTUSD from the testnet faucet. No value."}
        >
          <Button onClick={() => step("usd", () => requestTestUsd(w.address!))} disabled={!!busy}>
            {busy === "usd" ? "Sending…" : "Get 5,000 TESTUSD"}
          </Button>
        </Step>
        <Step n={5} done={false} locked={!hasUsd} title="Buy gold with protection" text="Choose an amount and a protection level. That's it.">
          <Link href="/protected" className="rounded-md bg-ice px-3 py-1.5 text-sm font-medium text-ink hover:bg-white">
            Start →
          </Link>
        </Step>
      </ol>
      {err && <p className="mt-3 text-sm text-rose-300">{err}</p>}
      {lastTx && (
        <p className="mt-3 text-sm text-emerald-300">
          Done · <TxLink hash={lastTx} />
        </p>
      )}
    </Card>
  );
}

function Step({ n, done, locked, title, text, children }: { n: number; done: boolean; locked?: boolean; title: string; text: string; children: ReactNode }) {
  return (
    <li className={`flex flex-wrap items-center gap-4 rounded-lg border p-3 ${done ? "border-emerald-400/30 bg-emerald-400/5" : "border-line"} ${locked ? "opacity-50" : ""}`}>
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${done ? "bg-emerald-400/20 text-emerald-300" : "bg-ice/10 text-ice"}`}
      >
        {done ? "✓" : n}
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-white">{title}</div>
        <div className="text-sm text-mute">{text}</div>
      </div>
      {!done && !locked && <div>{children}</div>}
    </li>
  );
}
