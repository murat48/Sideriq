"use client";
import Link from "next/link";
import { formatEther } from "ethers";
import { useEffect, useState, type ReactNode } from "react";
import { Button, TxLink, useAsync } from "@/components/ui";
import { f7, fpx, rel } from "@/lib/format";
import { ARB_SEPOLIA, MIN_FAUCET_ETH, evmBalances, requestArbTestUsd, useEvmWallet } from "@/lib/evm";
import { accountStatus, addTrustlines, friendbot, missingTrust, requestTestUsd } from "@/lib/onboard";
import { allOffers, spotPrice } from "@/lib/protocol";
import { PayoffChart } from "@/components/PayoffChart";
import { useWallet } from "@/lib/wallet";
import { FixtureBadge, Ingot, PRODUCTS, useProduct } from "@/lib/products";
import { EVM_ACCOUNTS_ENABLED } from "@/lib/evmAccount";

type Path = "stellar" | "ethereum";
const PATH_KEY = "sideriq.start.path";

/** One step of the start guide. Only the first step that is not done is shown in full. */
type StepDef = { title: string; text: string; done: boolean; action?: ReactNode };

export default function Home() {
  const prices = useAsync(() => Promise.all(PRODUCTS.map(async (p) => ({ p, d: await spotPrice(p.id).catch(() => null) }))), [], 60_000);
  const w = useWallet();
  const ev = useEvmWallet();
  const [path, setPathState] = useState<Path | null>(null);
  // remembered choice; otherwise a connected wallet tells which way the user came in
  useEffect(() => {
    const saved = localStorage.getItem(PATH_KEY);
    if (saved === "stellar" || saved === "ethereum") setPathState(saved);
    else if (ev.address && !w.address) setPathState("ethereum");
    else if (w.address) setPathState("stellar");
  }, [ev.address, w.address]);
  function choose(p: Path) {
    setPathState(p);
    localStorage.setItem(PATH_KEY, p);
  }

  const { product: P, setProduct } = useProduct();
  const offers = useAsync(allOffers, [], 60_000);
  const spot = prices.data?.find((x) => x.p.id === P.id)?.d?.price ?? null;
  // The example reads the newest live offer, so it shows a price someone can actually pay now.
  const offer =
    (offers.data ?? [])
      .toReversed()
      .find((o) => o.instrument === P.id && o.status[0] === "Open" && Number(o.valid_until) > Date.now() / 1000 && o.qty_filled < o.qty_total && !o.designated_buyer) ?? null;
  const qty = spot ? (EXAMPLE * S7) / spot : 0n;

  return (
    <div className="space-y-14 sm:space-y-20">
      <section className="grid items-center gap-9 lg:grid-cols-[1fr_1.1fr] lg:gap-14">
        <div>
          <h1 className="display text-[2.7rem] leading-[1.02] text-fg sm:text-7xl">Own gold. Soften the fall.</h1>
          <p className="mt-5 max-w-md text-lg text-mute">
            Buy gold, silver or a euro fund and, in the same transaction, protection that pays you if the price drops. Either both go through or
            nothing does.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/protected" className={`${primary} border border-accent !px-5 !py-3 !text-base`}>
              Buy with protection
            </Link>
            <a href="#start" className={`${secondary} !px-5 !py-3 !text-base`}>
              Set up a wallet
            </a>
          </div>
        </div>

        <div className="min-w-0">
          <div className="mb-3 grid grid-cols-3 gap-1 rounded-lg bg-well p-1" role="radiogroup" aria-label="Example asset">
            {(prices.data ?? PRODUCTS.map((p) => ({ p, d: null }))).map(({ p, d }) => (
              <button
                key={p.id}
                role="radio"
                aria-checked={p.id === P.id}
                onClick={() => setProduct(p.id)}
                title={`${p.source}${p.fixture ? " (FIXTURE: set by the deployer, not market data)" : ""}`}
                className={`rounded-md px-2 py-2 text-left sm:px-3 ${p.id === P.id ? "bg-field" : "hover:bg-panel"}`}
              >
                <span className="flex items-center text-sm font-medium text-fg">
                  <Ingot color={p.tint} className="mr-1.5 h-2.5 w-4" />
                  {p.name}
                </span>
                <span className="mt-0.5 block text-sm tabular-nums text-mute">
                  {d ? `$${fpx(d.price)}` : prices.loading ? "…" : "no live price"}
                  {p.fixture && <FixtureBadge />}
                </span>
              </button>
            ))}
          </div>
          {spot && offer ? (
            <PayoffChart
              key={P.id}
              demo
              mode="protected"
              product={P}
              payoff={offer.payoff}
              qty={qty}
              premium={(qty * offer.premium_per_unit + S7 - 1n) / S7}
              entry={spot}
              spot={spot}
              when={day(offer.expiry)}
              note="Example: 1,000 TESTUSD at today's price and the current offer, before swap fees."
            />
          ) : (
            <div className="grid h-[27rem] place-items-center rounded-xl bg-slab p-6 text-center text-slab-mute">
              {prices.loading || offers.loading ? "Reading live prices from Stellar…" : `No live ${P.noun} price or protection offer right now. Try another asset.`}
            </div>
          )}
        </div>
      </section>

      <section id="start" className="scroll-mt-6 rounded-xl bg-panel p-5 sm:p-8">
        <h2 className="display text-2xl text-fg">How do you want to start?</h2>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <Choice active={path === "stellar"} onClick={() => choose("stellar")} title="With a Stellar wallet" text="Freighter, xBull, LOBSTR, Albedo…" />
          <Choice active={path === "ethereum"} onClick={() => choose("ethereum")} title="From Ethereum" text="MetaMask on Arbitrum Sepolia" />
        </div>
        {path === "stellar" && <StellarGuide />}
        {path === "ethereum" && <EthereumGuide />}
      </section>

      <section className="grid gap-8 sm:grid-cols-3 sm:gap-10">
        <Fact title="Who pays you?" text="The seller of the protection. They lock the full maximum payout before you buy, so it is there at expiry." />
        <Fact title="What does it cost?" text="One premium, paid when you buy. If the price rises you keep the gain and lose only the premium." />
        <Fact title="Where does it stop?" text="Each offer covers a range. Below its lower price, losses grow again. The chart shows exactly where." />
      </section>

      <p className="text-sm text-mute">
        Want to check it yourself? Every contract, price feed and test transaction is listed in{" "}
        <Link href="/system" className="font-medium text-accent hover:underline">
          System &amp; evidence
        </Link>
        .
      </p>
    </div>
  );
}

const S7 = 10_000_000n;
const EXAMPLE = 1000n * S7; // TESTUSD spent in the hero example
const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function Fact({ title, text }: { title: string; text: string }) {
  return (
    <div className="border-t-2 border-fg pt-4">
      <h2 className="display text-lg text-fg">{title}</h2>
      <p className="mt-1.5 text-base text-mute">{text}</p>
    </div>
  );
}

function Choice({ active, onClick, title, text }: { active: boolean; onClick: () => void; title: string; text: string }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-lg border-2 bg-field p-4 text-left transition-colors ${active ? "border-accent" : "border-transparent hover:border-line"}`}
    >
      <div className="font-medium text-fg">{title}</div>
      <div className="mt-0.5 text-sm text-mute">{text}</div>
    </button>
  );
}

/** Progress bar + the current step with its single button; the full list is one click away. */
function Guide({ steps, err, done }: { steps: StepDef[]; err: string | null; done: ReactNode }) {
  const i = steps.findIndex((s) => !s.done);
  const cur = i === -1 ? null : steps[i];
  return (
    <div className="mt-6">
      <div className="flex gap-1.5">
        {steps.map((s, k) => (
          <div key={k} title={s.title} className={`h-1.5 flex-1 rounded-full ${s.done ? "bg-ok" : k === i ? "bg-fg" : "bg-line"}`} />
        ))}
      </div>
      {cur ? (
        <div className="mt-5 text-center">
          <div className="text-sm text-mute">
            Step {i + 1} of {steps.length}
          </div>
          <div className="mt-1 text-lg font-medium text-fg">{cur.title}</div>
          <p className="mx-auto mt-1 max-w-lg text-sm text-mute">{cur.text}</p>
          {cur.action && <div className="mt-4 flex flex-wrap justify-center gap-2">{cur.action}</div>}
        </div>
      ) : (
        <div className="mt-5 text-center">{done}</div>
      )}
      {err && <p className="mt-3 text-center text-sm text-bad">{err}</p>}
      <details className="mt-5 text-sm">
        <summary className="cursor-pointer text-center text-mute hover:text-accent">All steps</summary>
        <ol className="mx-auto mt-3 max-w-md space-y-1.5">
          {steps.map((s, k) => (
            <li key={k} className={`flex items-center gap-2 ${s.done ? "text-ok" : k === i ? "text-fg" : "text-mute"}`}>
              <span className="w-5 text-center">{s.done ? "✓" : k + 1}</span>
              {s.title}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function useStep(refresh: () => Promise<unknown>) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<{ hash: string; evm: boolean } | null>(null);
  async function run(name: string, f: () => Promise<unknown>, evm = false) {
    setBusy(name);
    setErr(null);
    try {
      const r = await f();
      if (r && typeof r === "object" && "hash" in r) setLastTx({ hash: String((r as { hash: string }).hash), evm });
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return { busy, err, lastTx, run };
}

function LastTx({ tx }: { tx: { hash: string; evm: boolean } | null }) {
  if (!tx) return null;
  return (
    <p className="mt-2 text-center text-xs text-ok">
      Done ·{" "}
      {tx.evm ? (
        <a className="underline" href={`${ARB_SEPOLIA.explorer}/tx/${tx.hash}`} target="_blank" rel="noreferrer">
          {tx.hash.slice(0, 10)}…
        </a>
      ) : (
        <TxLink hash={tx.hash} />
      )}
    </p>
  );
}

const primary = "rounded-md bg-accent px-4 py-2 text-sm font-semibold text-paper hover:bg-accent-deep";
const secondary = "rounded-md border border-fg/25 px-4 py-2 text-sm font-semibold text-fg hover:border-fg";

function StellarGuide() {
  const w = useWallet();
  const st = useAsync(async () => (w.address ? accountStatus(w.address) : null), [w.address], 15_000);
  const { busy, err, lastTx, run } = useStep(st.refresh);
  const s = st.data;
  const missing = missingTrust(s);

  const steps: StepDef[] = [
    {
      title: "Connect your Stellar wallet",
      text: "Freighter, xBull, LOBSTR, Albedo and more. Set the wallet to Testnet.",
      done: !!w.address,
      action: (
        <Button onClick={w.connect} disabled={w.connecting}>
          {w.connecting ? "Connecting…" : "Connect wallet"}
        </Button>
      ),
    },
    {
      title: "Activate your account",
      text: "Free test XLM pays the network fees.",
      done: !!s?.exists && s.xlm >= 5,
      action: (
        <Button onClick={() => run("xlm", () => friendbot(w.address!))} disabled={!!busy}>
          {busy === "xlm" ? "Activating…" : "Get free test XLM"}
        </Button>
      ),
    },
    {
      title: "Add the test tokens to your wallet",
      text: "One signature. Your wallet can then hold TESTUSD and the test gold, silver and euro-fund tokens (TGOLD, TSILVER, TEUR).",
      done: !!s?.exists && missing.length === 0,
      action: (
        <Button onClick={() => run("trust", () => addTrustlines(w.address!, w.sign, missing))} disabled={!!busy}>
          {busy === "trust" ? "Waiting for wallet…" : "Add tokens"}
        </Button>
      ),
    },
    {
      title: "Get test dollars",
      text: "5,000 TESTUSD, free, once a day. No value.",
      done: (s?.testusd ?? 0) >= 100,
      action: (
        <Button onClick={() => run("usd", () => requestTestUsd(w.address!))} disabled={!!busy}>
          {busy === "usd" ? "Sending…" : "Get 5,000 TESTUSD"}
        </Button>
      ),
    },
  ];

  return (
    <>
      <Guide
        steps={steps}
        err={err}
        done={
          <>
            <div className="text-lg font-medium text-fg">You are ready</div>
            <p className="mt-1 text-sm text-mute">
              You have {s ? s.testusd.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "…"} TESTUSD. Choose an amount and a protection level.
            </p>
            <Link href="/protected" className={`mt-4 inline-block ${primary}`}>
              Buy with protection →
            </Link>
          </>
        }
      />
      <LastTx tx={lastTx} />
    </>
  );
}

/** For someone arriving with MetaMask: funds on Arbitrum Sepolia, a Stellar account that receives the gold. */
function EthereumGuide() {
  const w = useWallet();
  const ev = useEvmWallet();
  const arb = useAsync(async () => {
    const r = await fetch("/api/deployments?file=arbitrum");
    return (await r.json()) as { testusd_oft?: string } | null;
  }, []);
  const bal = useAsync(async () => (ev.address ? evmBalances(ev.address, arb.data?.testusd_oft) : null), [ev.address, arb.data?.testusd_oft], 15_000);
  const st = useAsync(async () => (w.address ? accountStatus(w.address) : null), [w.address], 15_000);
  const { busy, err, lastTx, run } = useStep(() => Promise.all([bal.refresh(), st.refresh()]));
  const s = st.data;
  const usd = bal.data?.usd ?? 0n;
  const missing = missingTrust(s);
  const noMetaMask = ev.installed === false;

  // the Stellar side is three small actions; show only the next one
  let stellarAction: ReactNode = null;
  let stellarText = "What you buy and its protection are kept on Stellar. Connect any Stellar wallet set to Testnet.";
  const evmAcct = EVM_ACCOUNTS_ENABLED && !w.address;
  if (evmAcct && ev.stellarDeployed) {
    stellarText = "Your Stellar account is ready. Only your MetaMask key can authorize it.";
  } else if (evmAcct) {
    stellarText = ev.creatingAccount
      ? ev.creatingAccount
      : "We create a Stellar account controlled by your MetaMask key. No Stellar wallet or seed phrase needed, and no MetaMask prompt for this step.";
    stellarAction = (
      <>
        <Button onClick={() => run("acct", () => ev.createStellarAccount())} disabled={!!busy || !ev.address}>
          {busy === "acct" ? "Creating…" : "Create my Stellar account"}
        </Button>
        <button onClick={w.connect} disabled={w.connecting} className={secondary}>
          {w.connecting ? "Connecting…" : "I have a Stellar wallet"}
        </button>
      </>
    );
  } else if (!w.address)
    stellarAction = (
      <Button onClick={w.connect} disabled={w.connecting}>
        {w.connecting ? "Connecting…" : "Connect Stellar wallet"}
      </Button>
    );
  else if (s && (!s.exists || s.xlm < 5)) {
    stellarText = "Activate your Stellar account with free test XLM.";
    stellarAction = (
      <Button onClick={() => run("xlm", () => friendbot(w.address!))} disabled={!!busy}>
        {busy === "xlm" ? "Activating…" : "Activate account"}
      </Button>
    );
  } else if (s && missing.length > 0) {
    stellarText = "Allow your Stellar account to hold the test tokens (TGOLD, TSILVER, TEUR). One signature.";
    stellarAction = (
      <Button onClick={() => run("trust", () => addTrustlines(w.address!, w.sign, missing))} disabled={!!busy}>
        {busy === "trust" ? "Waiting for wallet…" : "Add test tokens"}
      </Button>
    );
  }

  const steps: StepDef[] = [
    {
      title: ev.address && !ev.onArbSepolia ? "Switch MetaMask to Arbitrum Sepolia" : "Connect MetaMask",
      text: noMetaMask
        ? ev.others.length
          ? "MetaMask is not installed in this browser, but another Ethereum wallet is."
          : "MetaMask is not installed in this browser."
        : "The test network (Arbitrum Sepolia) is added for you.",
      done: !!ev.address && ev.onArbSepolia,
      action:
        ev.address && !ev.onArbSepolia ? (
          <Button onClick={ev.switchNetwork}>Switch network</Button>
        ) : noMetaMask ? (
          <>
            {ev.others.map((o) => (
              <Button key={o.rdns} onClick={() => ev.connect(o.rdns)} disabled={ev.connecting}>
                Use {o.name}
              </Button>
            ))}
            <a href="https://metamask.io/download/" target="_blank" rel="noreferrer" className={secondary}>
              Install MetaMask ↗
            </a>
          </>
        ) : (
          <Button onClick={() => ev.connect()} disabled={ev.connecting}>
            {ev.connecting ? "Connecting…" : "Connect MetaMask"}
          </Button>
        ),
    },
    {
      title: "Get a little test ETH",
      text: `It pays the fees. 0.0005 ETH is enough.${bal.data ? ` You have ${Number(formatEther(bal.data.eth)).toFixed(4)} ETH.` : ""}`,
      done: !!bal.data && bal.data.eth >= MIN_FAUCET_ETH,
      action: (
        <>
          <a href={ARB_SEPOLIA.faucets} target="_blank" rel="noreferrer" className={primary}>
            Open free ETH faucets ↗
          </a>
          <Button kind="ghost" onClick={() => bal.refresh()}>
            I have it, check again
          </Button>
        </>
      ),
    },
    {
      title: "Get test dollars",
      text: "2,000 TESTUSD on Arbitrum Sepolia, free, once a day. No value.",
      done: usd >= 100n * 10_000_000n,
      action: (
        <Button onClick={() => run("usd", () => requestArbTestUsd(ev.address!), true)} disabled={!!busy}>
          {busy === "usd" ? "Sending…" : "Get 2,000 TESTUSD"}
        </Button>
      ),
    },
    {
      title: "Choose where your purchase arrives",
      text: stellarText,
      done: w.address ? !!s?.exists && missing.length === 0 : ev.stellarDeployed,
      action: stellarAction,
    },
  ];

  return (
    <>
      <Guide
        steps={steps}
        err={err ?? ev.error}
        done={
          <>
            <div className="text-lg font-medium text-fg">You are ready</div>
            <p className="mt-1 text-sm text-mute">
              You have {f7(usd)} TESTUSD on Arbitrum Sepolia. Send an order: MetaMask asks for two confirmations, and it completes on Stellar in a
              few minutes.
            </p>
            <Link href="/transfer" className={`mt-4 inline-block ${primary}`}>
              Send your order →
            </Link>
          </>
        }
      />
      <LastTx tx={lastTx} />
    </>
  );
}
