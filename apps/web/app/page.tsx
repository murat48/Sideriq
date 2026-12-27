"use client";
import Link from "next/link";
import { AccountChoice, CreateMlDsa, KeyBackup } from "@/components/AccountChoice";
import { formatEther } from "ethers";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, TxLink, useAsync } from "@/components/ui";
import { f7, fpx } from "@/lib/format";
import { ARB_SEPOLIA, MIN_FAUCET_ETH, evmBalances, requestArbTestUsd, useEvmWallet } from "@/lib/evm";
import { accountStatus, addTrustlines, friendbot, missingTrust, requestTestUsd } from "@/lib/onboard";
import { D } from "@/lib/config";
import { balance } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { productById } from "@/lib/products";
import { EVM_ACCOUNTS_ENABLED } from "@/lib/evmAccount";

type Path = "mldsa" | "stellar" | "ethereum";
/** The question of the first visit, and how the answers differ. */
const ACCOUNTS: Record<Path, { title: string; text: string; points: string[] }> = {
  mldsa: {
    title: "ML-DSA account",
    text: "No wallet needed",
    points: ["This browser signs for you, with a post-quantum signature", "Limits: 2,000 TESTUSD per transaction, 5,000 a day", "You keep a key file. If you lose it, nobody can restore the account"],
  },
  stellar: {
    title: "Stellar wallet",
    text: "Varial (Freighter), xBull, LOBSTR, Albedo…",
    points: ["You approve every order in your wallet", "No spending limit from us", "Your wallet's own recovery words restore it"],
  },
  ethereum: {
    title: "Ethereum wallet",
    text: "MetaMask, Rabby… on Arbitrum Sepolia",
    points: ["You pay on Arbitrum, and Stellar buys for you", "An order takes a few minutes and needs a little test ETH", "What you buy is kept in a Stellar account"],
  },
};
/** Set once an account was usable in this browser, so the setup does not flash while a wallet session is being restored. */
const HAD_KEY = "sideriq.hadAccount";

/** True while the account setup belongs at the top of the page: nobody can order yet, or the user is in the middle of it. */
function useSetupFirst(canAct: boolean) {
  const [first, setFirst] = useState(true);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (localStorage.getItem(HAD_KEY)) setFirst(false);
    const t = setTimeout(() => setSettled(true), 2500);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (canAct) {
      localStorage.setItem(HAD_KEY, "1");
      if (!settled) setFirst(false); // restored from an earlier visit; an account made now stays open until its last step
    } else if (settled) {
      localStorage.removeItem(HAD_KEY);
      setFirst(true);
    }
  }, [canAct, settled]);
  return [first, useCallback(() => setFirst(true), [])] as const;
}

/** One step of the start guide. Only the first step that is not done is shown in full. */
type StepDef = { title: string; text: string; done: boolean; action?: ReactNode };

export default function Home() {
  const w = useWallet();
  const ev = useEvmWallet();
  const [picked, choose] = useState<Path | null>(null);
  // the user's pick; otherwise the account that is already there. With neither, the page asks
  const path: Path | null =
    picked ?? (w.smartPending || (w.canAct && w.actAs === "smart") ? "mldsa" : w.address ? "stellar" : ev.address ? "ethereum" : null);
  const [picking, setPicking] = useState(false);
  const [setupFirst, openSetup] = useSetupFirst(w.canAct);

  const setup = (
    <section id="start" className="scroll-mt-6 rounded-xl bg-panel p-5 sm:p-8">
      {path ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 className="display text-2xl text-fg">Set up your {ACCOUNTS[path].title}</h2>
          <button type="button" onClick={() => setPicking(true)} className="text-sm font-medium text-accent hover:underline">
            Choose another account
          </button>
        </div>
      ) : (
        <>
          <h2 className="display text-2xl text-fg">{setupFirst ? "First, which account do you want to use?" : "Which account do you want to use?"}</h2>
          <p className="mt-1.5 text-base text-mute">Each one is a separate account with its own address and balance. All of them can buy and sell. You set it up once.</p>
          <div className="mt-5"><Accounts current={null} onPick={choose} /></div>
        </>
      )}
      {path === "mldsa" && <MlDsaGuide />}
      {path === "stellar" && <StellarGuide />}
      {path === "ethereum" && <EthereumGuide />}
    </section>
  );

  return (
    <div className="space-y-14 sm:space-y-20">
      {picking && <AccountWindow current={path} onPick={(k) => (choose(k), setPicking(false))} onClose={() => setPicking(false)} />}
      {setupFirst && setup}
      <section>
        <h1 className="display text-[2.5rem] leading-[1.04] text-fg sm:text-6xl">What do you want to do?</h1>
        <p className="mt-4 max-w-2xl text-lg text-mute">
          One signature starts a plan: buy gold every day, protect it if you want, and rotate into bonds.
        </p>
        {!setupFirst && w.canAct && !w.smart && (
          <p className="mt-3 text-sm text-mute">
            Your ML-DSA account is not set up (optional).{" "}
            <button type="button" onClick={() => (choose("mldsa"), openSetup(), window.scrollTo({ top: 0 }))} className="font-medium text-accent hover:underline">
              Set it up here
            </button>
          </p>
        )}
        <ul className="mt-9 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Goal href="/protected?goal=daily" title="Buy a little gold every day" text="Choose an amount and a number of days. Stop at any time and the rest comes back." />
          <Goal href="/protected?goal=floor" title="Buy gold with a price floor" text="Another user sells you the floor and locks the full payout first. It counts once, about a week later." />
          <Goal href="/protected?goal=bond" title="Buy gold, then move into bonds" text="At your target it is sold and all of the money buys a US bond token, in one transaction." />
          <Goal href="/sell" title="Sell gold I already have" text="Now, or when the price reaches the level you choose." />
          <Goal href="/options" title="Limit my loss until I sell" text="For gold you will sell soon. Somebody else carries a part of a fall and gets a part of a gain: limit your loss, or go half and half." />
          <Goal href="/options?sell=1" title="Earn with my dollars" text="Cover somebody's gold: you get a part of a gain, and pay a part of a fall." />
        </ul>
        {productById("TGOLDSIM") && (
          <Link href="/protected?goal=demo" className="group mt-3 flex flex-wrap items-center justify-between gap-x-8 gap-y-3 rounded-xl bg-slab p-6 text-paper">
            <span>
              <span className="block text-xl font-semibold">Just show me how it works</span>
              <span className="mt-1 block text-base text-slab-mute">One purchase, a 5% rise and the move into bonds, in minutes. FIXTURE: the price is simulated.</span>
            </span>
            <span className="font-semibold text-guard group-hover:underline">Try demo gold →</span>
          </Link>
        )}
      </section>

      {!setupFirst && setup}

      <section>
        <h2 className="display text-2xl text-fg sm:text-3xl">Also built in</h2>
        <div className="mt-5 grid gap-3 lg:grid-cols-2">
          <Tech
            href="/transfer"
            name="LayerZero"
            title="Pay from Ethereum, own on Stellar"
            text="One order on Arbitrum moves the money and the instructions together. Stellar buys, then reports back."
            path={["Arbitrum", "LayerZero", "Stellar"]}
            action="Buy from Ethereum"
          />
          <Tech
            href="/security"
            name="ML-DSA-65"
            title="Post-quantum signatures on your account"
            text="A Stellar smart account that accepts only ML-DSA-65 signatures, checked on chain by Protocol 30, with spending limits you set."
            path={["Your browser signs", "Contract verifies", "Order runs"]}
            action="Protect an account with ML-DSA"
            foot="It protects this account's authorization, not the whole network."
          />
        </div>
      </section>

      <section className="grid gap-8 sm:grid-cols-3 sm:gap-10">
        <Fact title="What if the price falls?" text="Without a price floor the loss is yours. With one, the seller of the floor makes up the difference below it, on one date about a week after the purchase. SIDERIQ itself guarantees nothing." />
        <Fact title="What does it cost?" text="SIDERIQ takes 0.2% of each daily purchase and of each switch into another asset. Plain sales, waiting and stopping are free. Pools take about 0.3% per trade." />
        <Fact title="Who holds the money?" text="A contract, for your account only. Nobody else can stop your plan or take money out, SIDERIQ included." />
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

/** One answer to "What do you want to do?". It opens the page with that answer already filled in. */
function Goal({ href, title, text }: { href: string; title: string; text: string }) {
  return (
    <li>
      <Link href={href} className="group flex h-full flex-col rounded-xl border-2 border-transparent bg-panel p-6 hover:border-accent">
        <span className="flex items-start justify-between gap-3 text-xl font-semibold text-fg">
          {title}
          <span aria-hidden className="text-accent transition-transform group-hover:translate-x-1">→</span>
        </span>
        <span className="mt-2 text-base text-mute">{text}</span>
      </Link>
    </li>
  );
}

function Fact({ title, text }: { title: string; text: string }) {
  return (
    <div className="border-t-2 border-fg pt-4">
      <h2 className="display text-lg text-fg">{title}</h2>
      <p className="mt-1.5 text-base text-mute">{text}</p>
    </div>
  );
}

/** One of the two technologies the product is built on, with the path a user's action takes through it. */
function Tech({ href, name, title, text, path, action, foot }: { href: string; name: string; title: string; text: string; path: string[]; action: string; foot?: string }) {
  return (
    <Link href={href} className="group flex flex-col rounded-xl bg-slab p-6 text-paper sm:p-7">
      <span className="display text-3xl text-guard sm:text-4xl">{name}</span>
      <span className="mt-4 text-lg font-semibold">{title}</span>
      <span className="mt-1.5 text-base text-slab-mute">{text}</span>
      <span className="mb-5 mt-6 flex items-center gap-2 text-sm">
        {path.map((s, i) => (
          <span key={s} className={`flex items-center gap-2 ${i ? "flex-1" : ""}`}>
            {i > 0 && <span aria-hidden className="h-px min-w-3 flex-1 bg-guard/60" />}
            <span>{s}</span>
          </span>
        ))}
      </span>
      {foot && <span className="mb-4 text-sm text-slab-mute">{foot}</span>}
      <span className="mt-auto font-semibold text-guard group-hover:underline">{action} →</span>
    </Link>
  );
}

function Accounts({ current, onPick }: { current: Path | null; onPick: (p: Path) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {(Object.keys(ACCOUNTS) as Path[]).map((k) => <Choice key={k} current={k === current} onClick={() => onPick(k)} {...ACCOUNTS[k]} />)}
    </div>
  );
}

/** The same question in a window over the page, for changing the answer. Esc and a click outside close it. */
function AccountWindow({ current, onPick, onClose }: { current: Path | null; onPick: (p: Path) => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
      aria-labelledby="account-window-title"
      className="m-auto w-[calc(100%-2rem)] max-w-5xl rounded-xl bg-panel p-0 text-fg backdrop:bg-black/50"
    >
      <div className="p-5 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <h2 id="account-window-title" className="display text-2xl text-fg">Which account do you want to use?</h2>
          <button type="button" onClick={() => ref.current?.close()} className="text-sm font-medium text-accent hover:underline">Close</button>
        </div>
        <p className="mb-5 mt-1.5 text-base text-mute">Each one is a separate account with its own address and balance.</p>
        <Accounts current={current} onPick={onPick} />
      </div>
    </dialog>
  );
}

function Choice({ current, onClick, title, text, points }: { current: boolean; onClick: () => void; title: string; text: string; points: string[] }) {
  return (
    <button onClick={onClick} className={`flex flex-col rounded-lg border-2 bg-field p-4 text-left transition-colors hover:border-accent ${current ? "border-accent" : "border-transparent"}`}>
      <div className="font-medium text-fg">{title}</div>
      <div className="mt-0.5 text-sm text-mute">{text}</div>
      <ul className="mb-4 mt-3 list-disc space-y-1 pl-4 text-sm text-fg">
        {points.map((x) => <li key={x}>{x}</li>)}
      </ul>
      <span className="mt-auto text-sm font-semibold text-accent">{current ? "Selected now" : "Use this →"}</span>
    </button>
  );
}

/** Progress bar + the current step with its single button; the full list is one click away. */
function Guide({ steps, err, done }: { steps: StepDef[]; err: string | null; done: ReactNode }) {
  const i = steps.findIndex((s) => !s.done);
  const cur = i === -1 ? null : steps[i];
  return (
    <div className="mt-6">
      <div className="mx-auto flex max-w-xs gap-1.5">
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

/** No wallet: the key is made in this browser, and the account is used only after its key file is saved. */
function MlDsaGuide() {
  const w = useWallet();
  const account = w.smart?.account ?? null;
  const bal = useAsync(async () => (account ? balance(D.testusd, account) : null), [account], 15_000);
  const { busy, err, lastTx, run } = useStep(bal.refresh);
  const steps: StepDef[] = [
    {
      title: "Create your ML-DSA account",
      text: "This browser makes an ML-DSA-65 key and opens a Stellar account that only this key controls. The key is never sent anywhere.",
      done: !!w.smart,
      action: <div className="w-full max-w-lg text-left"><CreateMlDsa /></div>,
    },
    {
      title: "Back it up",
      text: "The account is not used until its key file is saved.",
      done: !!w.smart && !w.smartPending,
      action: <div className="w-full max-w-lg text-left"><KeyBackup /></div>,
    },
    {
      title: "Get test dollars",
      text: "5,000 TESTUSD, free, once a day. They stand in for USDT0, which exists only on mainnet. No value.",
      done: (bal.data ?? 0n) >= 100n * 10_000_000n,
      action: (
        <Button onClick={() => run("usd", () => requestTestUsd(account!))} disabled={!!busy}>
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
            <p className="mt-1 text-sm text-mute">Your ML-DSA account has {f7(bal.data ?? 0n)} TESTUSD.</p>
            {w.actAs === "smart" ? (
              <Link href="/protected" className={`mt-4 inline-block ${primary}`}>Buy →</Link>
            ) : (
              <div className="mt-4"><Button onClick={() => w.setActAs("smart")}>Use my ML-DSA account</Button></div>
            )}
          </>
        }
      />
      <LastTx tx={lastTx} />
    </>
  );
}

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
      text: "One signature. Your wallet can then hold TESTUSD and the test gold, silver, euro-fund and bond tokens (TGOLD, TSILVER, TEUR, TBOND).",
      done: !!s?.exists && missing.length === 0,
      action: (
        <Button onClick={() => run("trust", () => addTrustlines(w.address!, w.sign, missing))} disabled={!!busy}>
          {busy === "trust" ? "Waiting for wallet…" : "Add tokens"}
        </Button>
      ),
    },
    {
      title: "Get test dollars",
      text: "5,000 TESTUSD, free, once a day. They stand in for USDT0, which exists only on mainnet. No value.",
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
              You have {s ? s.testusd.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "…"} TESTUSD. Choose how much to buy every day.
            </p>
            <Link href="/protected" className={`mt-4 inline-block ${primary}`}>
              Buy {"→"}
            </Link>
          </>
        }
      />
      <LastTx tx={lastTx} />
    </>
  );
}

/** For someone arriving with an Ethereum wallet: funds on Arbitrum Sepolia, a Stellar account that receives the gold. */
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

  // the Stellar side is three small actions; show only the next one
  let stellarAction: ReactNode = null;
  let stellarText = "What you buy and its protection are kept on Stellar. Connect any Stellar wallet set to Testnet.";
  const evmAcct = EVM_ACCOUNTS_ENABLED && !w.address;
  const mldsa = w.actAs === "smart";
  if (mldsa) {
    stellarText = "Your ML-DSA account is ready. Only your key file's key can authorize it.";
  } else if (evmAcct && ev.stellarDeployed) {
    stellarText = `Your Stellar account is ready. Only your ${ev.label} key can authorize it.`;
  } else if (evmAcct) {
    stellarText = ev.creatingAccount
      ? ev.creatingAccount
      : "We create a Stellar account for you. No Stellar wallet or seed phrase needed. How should it be protected?";
    stellarAction = (
      <div className="w-full max-w-lg text-left">
        <AccountChoice
          normalSub={`Your ${ev.label} key controls it. Nothing extra to keep.`}
          normalAction={
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => run("acct", () => ev.createStellarAccount())} disabled={!!busy || !ev.address}>
                {busy === "acct" ? "Creating…" : "Create my Stellar account"}
              </Button>
              <button onClick={w.connect} disabled={w.connecting} className={secondary}>
                {w.connecting ? "Connecting…" : "I have a Stellar wallet"}
              </button>
            </div>
          }
        />
      </div>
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
    stellarText = "Allow your Stellar account to hold the test tokens (TGOLD, TSILVER, TEUR, TBOND). One signature.";
    stellarAction = (
      <Button onClick={() => run("trust", () => addTrustlines(w.address!, w.sign, missing))} disabled={!!busy}>
        {busy === "trust" ? "Waiting for wallet…" : "Add test tokens"}
      </Button>
    );
  }

  const steps: StepDef[] = [
    {
      title: ev.address && !ev.onArbSepolia ? `Switch ${ev.label} to Arbitrum Sepolia` : "Connect your Ethereum wallet",
      text: "MetaMask, Rabby or another wallet that supports Arbitrum Sepolia. The network is added for you.",
      done: !!ev.address && ev.onArbSepolia,
      action:
        ev.address && !ev.onArbSepolia ? (
          <Button onClick={ev.switchNetwork}>Switch network</Button>
        ) : (
          <Button onClick={() => ev.choose()} disabled={ev.connecting}>
            {ev.connecting ? "Connecting…" : "Choose a wallet"}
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
      text: "2,000 TESTUSD on Arbitrum Sepolia, free, once a day. They stand in for USDT0, which exists only on mainnet. No value.",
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
      done: mldsa || (w.address ? !!s?.exists && missing.length === 0 : ev.stellarDeployed),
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
              You have {f7(usd)} TESTUSD on Arbitrum Sepolia. Send an order: your wallet asks for two confirmations, and it completes on Stellar in a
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
