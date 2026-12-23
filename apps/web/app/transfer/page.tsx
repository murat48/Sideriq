"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import { Contract } from "ethers";
import { encodeOrder } from "@sideriq/sdk";
import { Addr, Advanced, Badge, Button, Card, Field, Input, PageHeader, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { D, LZ } from "@/lib/config";
import { f7, fpx, safeP7, ts } from "@/lib/format";
import { allOffers, spotPrice } from "@/lib/protocol";
import { hex, read, tryRead, unhex } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { ARB_SEPOLIA, MIN_FAUCET_ETH, arbRead, errText, evmBalances, feeOverrides, requestArbTestUsd, useEvmWallet } from "@/lib/evm";
import { accountStatus } from "@/lib/onboard";
import { EVM_ACCOUNTS_ENABLED } from "@/lib/evmAccount";
import { ProductPicker, useProduct } from "@/lib/products";
import { AccountChoice } from "@/components/AccountChoice";
import { DatePicker } from "@/components/DatePicker";
import { Choice } from "@/components/Choices";
import { DEFAULT_LEVEL, LEVEL_NAMES, atLeast, premiumOf, worthText } from "@/lib/guarantee";
import { secureOffer, useGuaranteeDate, useQuotes } from "@/lib/quotes";

const S7 = 10_000_000n;
const ABI = [
  "function quoteSubmit((uint8 ownerType,bytes32 owner,bytes12 instrument,uint8 orderType,uint128 amountIn,uint128 limitPrice,uint128 minOut,uint8 payoffType,uint128 strikeHigh,uint128 strikeLow,uint128 protectQty,uint128 maxPremium,uint64 expiryMin,uint64 expiryMax,uint64 deadline) o,address user,bytes extraOptions) view returns ((uint256 nativeFee,uint256 lzTokenFee))",
  "function submitIntent((uint8 ownerType,bytes32 owner,bytes12 instrument,uint8 orderType,uint128 amountIn,uint128 limitPrice,uint128 minOut,uint8 payoffType,uint128 strikeHigh,uint128 strikeLow,uint128 protectQty,uint128 maxPremium,uint64 expiryMin,uint64 expiryMax,uint64 deadline) o,bytes extraOptions) payable returns (bytes32 orderId,(bytes32 guid,uint64 nonce,(uint256 nativeFee,uint256 lzTokenFee) fee) receipt)",
  "function quoteFundedSubmit((uint8 ownerType,bytes32 owner,bytes12 instrument,uint8 orderType,uint128 amountIn,uint128 limitPrice,uint128 minOut,uint8 payoffType,uint128 strikeHigh,uint128 strikeLow,uint128 protectQty,uint128 maxPremium,uint64 expiryMin,uint64 expiryMax,uint64 deadline) o,address user,bytes oftOptions) view returns ((uint256 nativeFee,uint256 lzTokenFee))",
  "function submitFundedIntent((uint8 ownerType,bytes32 owner,bytes12 instrument,uint8 orderType,uint128 amountIn,uint128 limitPrice,uint128 minOut,uint8 payoffType,uint128 strikeHigh,uint128 strikeLow,uint128 protectQty,uint128 maxPremium,uint64 expiryMin,uint64 expiryMax,uint64 deadline) o,bytes oftOptions) payable returns (bytes32 orderId,(bytes32 guid,uint64 nonce,(uint256 nativeFee,uint256 lzTokenFee) fee) receipt)",
  "function escrowAmount((uint8 ownerType,bytes32 owner,bytes12 instrument,uint8 orderType,uint128 amountIn,uint128 limitPrice,uint128 minOut,uint8 payoffType,uint128 strikeHigh,uint128 strikeLow,uint128 protectQty,uint128 maxPremium,uint64 expiryMin,uint64 expiryMax,uint64 deadline) o) pure returns (uint256)",
  "function oft() view returns (address)",
  "function nextOrderId(address user) view returns (bytes32)",
  "function intents(bytes32) view returns (address user,uint8 status,bool cancelRequested,bytes32 guid,uint64 stellarOrder,uint128 amount,uint64 optionPosition,uint64 lastAckAt)",
];
const ERC20 = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
];
const EVM_STATUS = ["None", "Sent", "Received", "Funded", "Executed", "Cancelled"];
/** TESTUSD OFT: shared decimals 6, local 7, so amounts are whole multiples of 10 base units. */
const up10 = (v: bigint) => ((v + 9n) / 10n) * 10n;

/** Stellar owner as (type, 32 raw bytes): G = ed25519 key, C = contract id. */
function stellarOwner(a: string): [0 | 1, Uint8Array] {
  return a.startsWith("C") ? [1, StrKey.decodeContract(a)] : [0, StrKey.decodeEd25519PublicKey(a)];
}

export default function Transfer() {
  const w = useWallet();
  const ev = useEvmWallet();
  const tx = useTx();
  const evm = useAsync(async () => {
    const r = await fetch("/api/deployments?file=arbitrum");
    return (await r.json()) as { intent_gateway?: string; enforced_options?: string; testusd_oft?: string } | null;
  }, []);
  const gw = useAsync(async () => ({ count: await read<bigint>(D.gateway, "intent_count"), engine: await read<string>(D.gateway, "engine") }), [], 30_000);
  // re-read every 20 s: other orders use up offer capacity while the page is open
  const offers = useAsync(allOffers, [], 20_000);
  const [spend, setSpend] = useState("");
  // "spot": just buy gold now; "protected": gold + protection until a set date
  const [limit, setLimit] = useState("");
  const { product: P } = useProduct();
  // max price defaults to 7% above the product's reference price; reset when the product changes
  const ref = useAsync(() => spotPrice(P.id).catch(() => null), [P.id], 60_000);
  const [limitFor, setLimitFor] = useState("");
  useEffect(() => {
    if (!ref.data || limitFor === P.id) return;
    setLimitFor(P.id);
    setLimit(fpx((ref.data.price * 103n) / 100n).replace(/,/g, ""));
  }, [ref.data, P.id, limitFor]);
  const [lookup, setLookup] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [funded, setFunded] = useState(true);
  const [ownerInput, setOwnerInput] = useState("");
  const [editOwner, setEditOwner] = useState(false);
  const [drip, setDrip] = useState<{ busy: boolean; msg: string | null; err: boolean }>({ busy: false, msg: null, err: false });
  async function getTestUsd() {
    if (!ev.address) return;
    setDrip({ busy: true, msg: null, err: false });
    try {
      const r = await requestArbTestUsd(ev.address);
      setDrip({ busy: false, msg: `Sent 2,000 TESTUSD · ${r.hash.slice(0, 10)}…`, err: false });
      bal.refresh();
    } catch (e) {
      setDrip({ busy: false, msg: (e as Error).message, err: true });
    }
  }
  const bal = useAsync(async () => (ev.address ? evmBalances(ev.address, evm.data?.testusd_oft) : null), [ev.address, evm.data?.testusd_oft], 20_000);

  // Stellar account that receives the gold + protection: typed in, the acting Stellar account, or else the
  // MetaMask user's own Stellar account (its address is known before it exists; it is created when the order is sent).
  const mmAccount = EVM_ACCOUNTS_ENABLED && ev.address ? ev.stellarAccount : null;
  const ownerAddr = (ownerInput.trim() || w.actor || mmAccount) ?? null;
  const usingMm = !!mmAccount && ownerAddr === mmAccount;
  const ownerValid = !!ownerAddr && (StrKey.isValidEd25519PublicKey(ownerAddr) || StrKey.isValidContract(ownerAddr));
  const ownerSt = useAsync(async () => (ownerValid && ownerAddr!.startsWith("G") ? accountStatus(ownerAddr!) : null), [ownerAddr, ownerValid], 30_000);
  const ownerProblem = !ownerAddr
    ? "Connect a Stellar wallet or paste a Stellar address."
    : !ownerValid
      ? "Not a valid Stellar address (G… or C…)."
      : ownerSt.data && !ownerSt.data.exists
        ? "This Stellar account does not exist yet: fund it with test XLM (home page, step 2)."
        : ownerSt.data && !ownerSt.data.trust[P.id]
          ? `This Stellar account cannot receive ${P.id} yet: enable the test tokens (home page).`
          : null;

  const amt = safeP7(spend);
  const lim = safeP7(limit);
  // protection quantity = the minimum gold out (99% of what the limit price implies)
  const needQty = amt && lim ? (amt * S7 * 99n) / (lim * 100n) : 0n;
  // offers the keeper can still fill when the order arrives: valid for 15+ min, enough unsold capacity
  const [level, setLevel] = useState<number>(DEFAULT_LEVEL);
  const until = useGuaranteeDate();
  const quotes = useQuotes({ product: P.id, expiry: until.expiry, offers: offers.data, spot: ref.data?.price ?? null, need: needQty, validFor: 900 });
  const { levels } = quotes;
  const mode = level < 0 ? "spot" : "protected";
  const offer = level < 0 ? undefined : (levels[level] ?? undefined);

  function order() {
    if (!ownerAddr || !ownerValid || !amt || !lim) return null;
    const [ownerType, owner] = stellarOwner(ownerAddr);
    const minOut = needQty; // at least 99% of what the limit price implies
    const inst = new Uint8Array(12);
    inst.set(new TextEncoder().encode(P.id));
    const base = {
      ownerType,
      owner: "0x" + hex(owner),
      instrument: "0x" + hex(inst),
      amountIn: up10(amt),
      limitPrice: lim,
      minOut,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
    };
    // spot buy (payload order_type 1): no protection fields, all must be zero
    if (mode === "spot")
      return { ...base, orderType: 1, payoffType: 0, strikeHigh: 0n, strikeLow: 0n, protectQty: 0n, maxPremium: 0n, expiryMin: 0n, expiryMax: 0n };
    if (!offer) return null;
    const protectQty = minOut;
    const premium = (protectQty * offer.premium_per_unit + S7 - 1n) / S7;
    return {
      ...base,
      orderType: 2,
      payoffType: 1,
      strikeHigh: offer.payoff[1],
      strikeLow: 0n,
      protectQty,
      maxPremium: up10(premium + premium / 50n + 1n),
      expiryMin: offer.expiry,
      expiryMax: offer.expiry,
    };
  }
  const o = order();
  // what submitFundedIntent pulls from the wallet (SideriqIntentGateway.escrowAmount)
  const escrowNeed = o ? o.amountIn + o.maxPremium : 0n;
  const shortFunds = funded && !!o && !!bal.data && bal.data.usd < escrowNeed;
  const preview = o
    ? encodeOrder({
        orderId: new Uint8Array(32),
        ownerType: o.ownerType,
        owner: unhex(o.owner),
        instrument: P.id,
        orderType: o.orderType as 1 | 2,
        amountIn: o.amountIn,
        limitPrice: o.limitPrice,
        minOut: o.minOut,
        payoffType: o.payoffType as 0 | 1 | 2,
        strikeHigh: o.strikeHigh,
        strikeLow: o.strikeLow,
        protectQty: o.protectQty,
        maxPremium: o.maxPremium,
        expiryMin: o.expiryMin,
        expiryMax: o.expiryMax,
        deadline: o.deadline,
        fundingRef: funded && evm.data?.testusd_oft ? unhex(evm.data.testusd_oft.slice(2).padStart(64, "0")) : new Uint8Array(32),
        refundTo: new Uint8Array(32),
        policyHash: new Uint8Array(32),
      })
    : null;

  async function submit() {
    const addr = evm.data?.intent_gateway;
    if (!o || !addr) return;
    await tx.run(async (st) => {
      try {
        return await send(st);
      } catch (e) {
        throw new Error(errText(e));
      }
    });
  }

  async function send(st: (s: string) => void) {
    const addr = evm.data?.intent_gateway;
    const o = order();
    if (!o || !addr || (o.orderType === 2 && !offer)) throw new Error("Order is not ready.");
    // a date quoted on request: the writer opens the offer now, for anyone, long enough for the order to arrive
    const offerId = o.orderType === 2 ? await secureOffer(P.id, offer!, o.protectQty, null, st) : null;
    // last check against the chain, right before signing: is the chosen offer still open with enough capacity?
    const fresh = o.orderType === 2 ? (await allOffers()).find((x) => x.id === offerId) : null;
    if (o.orderType === 2 && (!fresh || fresh.status[0] !== "Open" || fresh.qty_total - fresh.qty_filled < o.protectQty)) {
      await offers.refresh();
      throw new Error("That protection offer just ran out of capacity. The page has been updated: try a smaller amount or another offer.");
    }
    if (usingMm && !ev.stellarDeployed) {
      st("Creating your Stellar account (no MetaMask prompt)…");
      await ev.createStellarAccount();
    }
    {
      st("Checking MetaMask network…");
      const signer = await ev.signer();
      const me = await signer.getAddress();
      const c = new Contract(addr, ABI, signer);
      let t;
      const orderId: string = await c.nextOrderId(me);
      if (funded) {
        const token = new Contract(await c.oft(), ERC20, signer);
        const escrow: bigint = await c.escrowAmount(o);
        const bal: bigint = await token.balanceOf(me);
        if (bal < escrow) throw new Error(`Need ${f7(escrow)} TESTUSD on Arbitrum Sepolia, have ${f7(bal)}.`);
        if ((await token.allowance(me, addr)) < escrow) {
          st(`Approve ${f7(escrow)} TESTUSD for the intent gateway…`);
          await (await token.approve(addr, escrow, await feeOverrides())).wait();
        }
        st("Quoting LayerZero fee (OFT transfer + compose)…");
        const fee = await c.quoteFundedSubmit(o, me, "0x");
        st("Confirm submitFundedIntent in your EVM wallet…");
        t = await c.submitFundedIntent(o, "0x", { value: fee.nativeFee, ...(await feeOverrides()) });
      } else {
        st("Quoting LayerZero fee…");
        const fee = await c.quoteSubmit(o, me, "0x");
        st("Confirm submitIntent in your EVM wallet…");
        t = await c.submitIntent(o, "0x", { value: fee.nativeFee, ...(await feeOverrides()) });
      }
      st("Waiting for Arbitrum Sepolia confirmation…");
      await t.wait();
      setSent(orderId);
      setLookup(orderId);
      bal.refresh();
      return { hash: t.hash };
    }
  }

  const status = useAsync(async () => {
    if (!/^0x[0-9a-fA-F]{64}$/.test(lookup)) return null;
    const id = unhex(lookup);
    const { xdr } = await import("@stellar/stellar-sdk");
    const key = xdr.ScVal.scvBytes(Buffer.from(id));
    const stellar = await tryRead<Record<string, unknown>>(D.gateway, "intent", [key]);
    const ack = await tryRead<[number, bigint, bigint, bigint]>(D.gateway, "ack_status", [key]);
    let evmState: unknown = null;
    if (evm.data?.intent_gateway) {
      try {
        evmState = await new Contract(evm.data.intent_gateway, ABI, arbRead).intents(lookup);
      } catch {
        /* RPC unavailable */
      }
    }
    return { stellar, ack, evmState: evmState as null | { status: bigint; stellarOrder: bigint; optionPosition: bigint } };
  }, [lookup, evm.data?.intent_gateway], 15_000);

  const deployed = !!evm.data?.intent_gateway;

  return (
    <>
      <PageHeader
        title={`Buy ${P.noun} from Ethereum`}
        sub="Pay with MetaMask on Arbitrum Sepolia. LayerZero carries your order and its funds to Stellar, where it is bought for you. The result comes back the same way."
      />

      <Card title="Connect your wallets" className="mb-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div className={`rounded-lg bg-field p-4`}>
            <div className="flex flex-wrap items-center justify-between gap-3 sm:flex-nowrap">
              <div>
                <div className="text-sm font-medium text-fg">Pay from: {ev.address && ev.name ? ev.name : "MetaMask"} (Arbitrum Sepolia)</div>
                <div className="text-xs text-mute">Signs the order and pays TESTUSD + the LayerZero fee in ETH.</div>
              </div>
              {ev.address ? (
                <button onClick={ev.disconnect} title="Disconnect" className="rounded-md border border-line px-2 py-1 font-mono text-xs text-accent hover:border-accent">
                  {ev.address.slice(0, 6)}…{ev.address.slice(-4)}
                </button>
              ) : (
                <Button onClick={() => ev.connect()} disabled={ev.connecting}>
                  {ev.connecting ? "Check your wallet…" : "Connect MetaMask"}
                </Button>
              )}
            </div>
            {ev.installed === false && !ev.address && !ev.error && (
              <p className="mt-2 text-xs text-warn">
                MetaMask not detected.{" "}
                <a className="underline" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
                  Install it
                </a>
                , then reload this page.
              </p>
            )}
            {ev.address && !ev.onArbSepolia && (
              <div className="mt-2 flex items-center gap-2 text-xs text-warn">
                MetaMask is on another network.
                <Button kind="ghost" onClick={ev.switchNetwork}>
                  Switch to Arbitrum Sepolia
                </Button>
              </div>
            )}
            {ev.address && (
              <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <div>
                  <div className="text-xs text-mute">ETH (fees)</div>
                  <div className="font-mono">{bal.data ? (Number(bal.data.eth) / 1e18).toFixed(5) : "…"}</div>
                  {bal.data && bal.data.eth < MIN_FAUCET_ETH && (
                    <a className="text-xs text-accent underline" href={ARB_SEPOLIA.faucets} target="_blank" rel="noreferrer">
                      Get test ETH
                    </a>
                  )}
                </div>
                <div>
                  <div className="text-xs text-mute">TESTUSD</div>
                  <div className="font-mono">{bal.data ? f7(bal.data.usd) : "…"}</div>
                </div>
              </div>
            )}
            {ev.address && bal.data && bal.data.usd < 20_000_000_000n && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button kind="ghost" onClick={getTestUsd} disabled={drip.busy || bal.data.eth < MIN_FAUCET_ETH}>
                  {drip.busy ? "Sending…" : "Get 2,000 test TESTUSD"}
                </Button>
                <span className="text-xs text-mute">
                  {bal.data.eth < MIN_FAUCET_ETH ? (
                    <>
                      First get a little test ETH (0.0005 or more):{" "}
                      <a className="text-accent underline" href={ARB_SEPOLIA.faucets} target="_blank" rel="noreferrer">
                        ETH faucets ↗
                      </a>
                    </>
                  ) : (
                    "Free testnet faucet, once a day. No value."
                  )}
                </span>
              </div>
            )}
            {drip.msg && <p className={`mt-1 break-words text-xs ${drip.err ? "text-bad" : "text-ok"}`}>{drip.msg}</p>}
            {ev.error && <p className="mt-2 break-words text-xs text-bad">{ev.error}</p>}
            {!ev.address && ev.installed === false && ev.others.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-mute">
                Or use another EVM wallet found in this browser:
                {ev.others.map((o) => (
                  <Button key={o.rdns} kind="ghost" onClick={() => ev.connect(o.rdns)} disabled={ev.connecting}>
                    Use {o.name}
                  </Button>
                ))}
              </div>
            )}
          </div>

          {((usingMm && !ev.stellarDeployed) || w.smartPending) && !editOwner ? (
            <div>
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium text-fg">Your purchase arrives in a new Stellar account. How should it be protected?</span>
                <button onClick={() => setEditOwner(true)} className="text-xs text-accent hover:underline">
                  Use another address
                </button>
              </div>
              <AccountChoice normalSub="Your MetaMask key controls it. Nothing extra to keep. Created with your first order." />
            </div>
          ) : ownerValid && !ownerProblem && !editOwner ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-field px-4 py-3 text-sm">
              <div className="text-mute">
                Your purchase arrives in{" "}
                <span className="text-fg">
                  {ownerInput.trim()
                    ? "the pasted Stellar address"
                    : usingMm
                      ? "your Stellar account (controlled by MetaMask)"
                      : w.actAs === "smart"
                        ? "your ML-DSA smart account"
                        : `your ${w.walletName ?? "Stellar wallet"}`}
                </span>{" "}
                <span className="font-mono text-xs text-accent" title={ownerAddr!}>
                  {ownerAddr!.slice(0, 5)}…{ownerAddr!.slice(-4)}
                </span>
                {usingMm && !w.smart && (
                  <>
                    {" · "}
                    <Link href="/security" className="text-xs text-accent hover:underline">Protect with ML-DSA instead</Link>
                  </>
                )}
              </div>
              <button onClick={() => setEditOwner(true)} className="text-xs text-accent hover:underline">
                Change
              </button>
            </div>
          ) : (
            <div className="rounded-lg bg-field p-4">
              <div className="flex flex-wrap items-center justify-between gap-3 sm:flex-nowrap">
                <div>
                  <div className="text-sm font-medium text-fg">Receive on: a Stellar account</div>
                  <div className="text-xs text-mute">Gets what you buy and the protection. Connect a Stellar wallet or paste an address.</div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!w.address && (
                    <Button kind="ghost" onClick={w.connect} disabled={w.connecting}>
                      {w.connecting ? "Connecting…" : "Connect Stellar wallet"}
                    </Button>
                  )}
                  {editOwner && (
                    <Button
                      kind="ghost"
                      onClick={() => {
                        setOwnerInput("");
                        setEditOwner(false);
                      }}
                    >
                      {mmAccount || w.actor ? "Use my account" : "Done"}
                    </Button>
                  )}
                </div>
              </div>
              <div className="mt-3">
                <Input value={ownerInput} placeholder="G… or C… Stellar address" onChange={(e) => setOwnerInput(e.target.value)} />
                {ownerProblem && <p className="mt-1 text-xs text-warn">{ownerProblem}</p>}
                {ownerInput.trim() && ownerValid && !ownerProblem && (
                  <button onClick={() => setEditOwner(false)} className="mt-1 text-xs text-accent hover:underline">
                    Use this address
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr] lg:items-start">
        <Card title="1. Send your order">
          <div className="space-y-3">
            <ProductPicker />
            <Field label="How much do you want to spend? (TESTUSD on Arbitrum)" hint={bal.data ? `You have ${f7(bal.data.usd)} TESTUSD on Arbitrum` : undefined}>
              <Input value={spend} onChange={(e) => setSpend(e.target.value)} placeholder="Amount, e.g. 500" inputMode="decimal" />
            </Field>
            <div>
              <div className="mb-2 text-sm font-medium text-fg">How much should be guaranteed?</div>
              <div className="space-y-2" role="radiogroup" aria-label="Guaranteed worth">
                {levels.map((x, i) =>
                  x ? (
                    <Choice
                      key={LEVEL_NAMES[i]}
                      selected={level === i}
                      onSelect={() => setLevel(i)}
                      title={needQty > 0n && amt ? `At least $${worthText(atLeast(x, needQty))}` : `$${fpx(x.payoff[1])} per ${P.unit} guaranteed`}
                      sub={`${needQty > 0n && amt ? `$${fpx(x.payoff[1])} per ${P.unit} guaranteed on` : "On"} ${ts(x.expiry).slice(0, 10)}`}
                      side={<>costs<br /><strong>{needQty > 0n ? `$${f7(premiumOf(x, needQty))}` : `$${fpx(x.premium_per_unit)} per ${P.unit}`}</strong></>}
                    />
                  ) : null,
                )}
                <Choice selected={level < 0} onSelect={() => setLevel(-1)} title="No guarantee" sub={`Just buy ${P.noun}.`} side="free" />
              </div>
            </div>
            {level >= 0 && <DatePicker d={until} any={quotes.any} shown={offer?.expiry ?? null} />}
            {!amt ? (
              <p className="text-sm text-mute">Enter an amount to see what you get. Unused funds are refunded to your Stellar account.</p>
            ) : (
            <div className="rounded-lg bg-field p-4 text-sm">
              <div className="flex justify-between gap-2">
                <span className="text-mute">You get</span>
                <span className="text-fg">at least {f7(needQty, P.qtyDp)} {P.id}</span>
              </div>
              {mode === "protected" && !offer && (
                <p className="mt-1 text-warn">This guarantee is not on sale for this amount right now. Choose another one or a smaller amount.</p>
              )}
              <p className="mt-2 text-xs text-mute">Unused funds are refunded to your Stellar account.</p>
            </div>
            )}
          </div>
          <div className="mt-4 flex items-center gap-3">
            {ev.address ? (
              <Button onClick={submit} disabled={!deployed || !o || w.smartPending || !!ownerProblem || tx.busy || shortFunds || (funded && !evm.data?.testusd_oft)}>
                {funded ? "Send order + funds" : "Send order (test escrow funding)"}
              </Button>
            ) : (
              <Button onClick={() => ev.connect()} disabled={ev.connecting}>
                Connect MetaMask to send
              </Button>
            )}
            {!deployed && <Badge tone="warn">EVM side not deployed yet</Badge>}
          </div>
          {shortFunds && o && bal.data && (
            <div className="mt-2 text-sm text-warn">
              {sent ? "Order sent. For another order: " : ""}
              {o.maxPremium > 0n ? `${f7(o.amountIn)} TESTUSD plus up to ${f7(o.maxPremium)} protection premium needs ${f7(o.amountIn + o.maxPremium)}` : `This order needs ${f7(o.amountIn)} TESTUSD`}, and you have{" "}
              {f7(bal.data.usd)} on Arbitrum Sepolia.
              {(() => {
                // The premium scales with the amount, so the affordable spend is balance × amountIn / (amountIn + premium), rounded down to whole TESTUSD.
                const max = ((bal.data.usd * o.amountIn) / (o.amountIn + o.maxPremium) / S7) * S7 - S7;
                return max > 0n ? (
                  <button className="ml-2 underline hover:text-fg" onClick={() => setSpend((max / S7).toString())}>
                    Use {f7(max, 0)} instead
                  </button>
                ) : (
                  <> Get more test TESTUSD above.</>
                );
              })()}
            </div>
          )}
          <TxStatus s={tx} />
          <Advanced title="Settings">
            <Field label={`Max price per ${P.id}`} hint={ref.data ? `Now $${fpx(ref.data.price)} (${P.source}). A lower limit guarantees more, but the order may not fill.` : undefined}>
              <Input value={limit} onChange={(e) => setLimit(e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={funded} onChange={(e) => setFunded(e.target.checked)} disabled={!evm.data?.testusd_oft} />
              Send the funds with the order (recommended)
              {!funded && <span className="text-xs text-mute">(off: no TESTUSD leaves your wallet; a SIDERIQ test escrow on Stellar pays instead)</span>}
              {!evm.data?.testusd_oft && <Badge tone="warn">OFT not deployed</Badge>}
            </label>
          </Advanced>
          {preview && (
            <Advanced title={`Message payload (${preview.length} bytes)`}>
              <p className="text-xs text-mute">Payload v1; the order id is assigned on-chain.</p>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-field p-2 font-mono text-[10px] text-accent/80">{hex(preview)}</pre>
            </Advanced>
          )}
        </Card>

        <Card title="2. Track it">
          {!lookup && <p className="mb-4 text-sm text-mute">After you send, the order appears here and moves through five steps: sent, delivered, funded, bought, confirmed back on Arbitrum. You can also paste an earlier order ID.</p>}
          <Field label="Order ID">
            <Input value={lookup} onChange={(e) => setLookup(e.target.value.trim())} placeholder="0x…" />
          </Field>
          {sent && <p className="mt-2 text-xs text-mute">Sent {sent.slice(0, 18)}…. LayerZero delivery to Stellar typically takes minutes on testnet.</p>}
          {status.data && (
            <div className="mt-4 space-y-2 text-sm">
              <Step done={!!status.data.evmState && status.data.evmState.status >= 1n} label="Sent on Arbitrum Sepolia" />
              <Step done={!!status.data.stellar} label={`Delivered to Stellar gateway${status.data.stellar ? ` (status ${String((status.data.stellar as { status: string[] }).status[0])})` : ""}`} />
              <Step done={!!status.data.ack && status.data.ack[0] >= 2} label={`Funded on Stellar (${fundedViaOft(status.data.stellar) ? "LayerZero OFT credit" : "test escrow"})`} />
              <Step done={!!status.data.ack && status.data.ack[0] === 3} label={`Executed by order engine${status.data.ack?.[3] ? `, option #${status.data.ack[3]}` : ""}`} />
              <Step done={!!status.data.evmState && status.data.evmState.status >= 4n} label={`ACK received on Arbitrum (${status.data.evmState ? EVM_STATUS[Number(status.data.evmState.status)] : "unknown"})`} />
              {status.data.ack && <p className="text-xs text-mute">Stellar ACK status {status.data.ack[0]}, engine order #{String(status.data.ack[1])}, amount {f7(status.data.ack[2])}</p>}
            </div>
          )}
        </Card>
      </div>

      <Advanced title="Technical details (LayerZero)">
        <div className="grid gap-4 md:grid-cols-4">
          <Stat label="Stellar EID" value={LZ.stellar.eid} sub={<Addr a={LZ.stellar.endpoint} />} />
          <Stat label="Arbitrum Sepolia EID" value={LZ.arbitrumSepolia.eid} sub={<span className="font-mono">{LZ.arbitrumSepolia.endpoint.slice(0, 10)}…</span>} />
          <Stat label="Stellar gateway (OApp)" value={gw.data ? `${gw.data.count} intents` : "…"} sub={<Addr a={D.gateway} />} />
          <Stat
            label="EVM intent gateway"
            value={deployed ? <span className="text-base">deployed</span> : <span className="text-base text-warn">not deployed</span>}
            sub={deployed ? <span className="font-mono">{evm.data!.intent_gateway!.slice(0, 12)}…</span> : "needs Arbitrum Sepolia ETH; see DEMO_RUNBOOK"}
          />
        </div>
        <p className="text-sm text-mute">
          Funding: TESTUSD moves through a LayerZero OFT (Stellar: LayerZero&apos;s Stellar OFT locking the TESTUSD SAC; Arbitrum: a mint/burn
          TESTUSD OFT with no mint function), with the order as the OFT compose message. It is the same OFT mechanism USDT0 uses, shown with a
          test token: TESTUSD has no value and is not USDT0, and USDT0 itself is mainnet-only. The message-only path, funded on Stellar from a
          labelled test escrow, is still available.
        </p>
        <p className="text-sm text-mute">
          Security: the Stellar gateway accepts messages only from the LayerZero endpoint for the configured peer (Arbitrum Sepolia gateway), dedupes
          by GUID and records malformed payloads as rejected instead of panicking. Source-chain users cannot move Stellar funds they do not own:
          execution outputs and refunds go only to the Stellar owner named in the order.
        </p>
      </Advanced>
    </>
  );
}

/** OFT-funded intents carry the OFT address as fundingRef; message-only ones carry zero. */
function fundedViaOft(i: Record<string, unknown> | null | undefined): boolean {
  const r = i?.funding_ref as Uint8Array | undefined;
  return !!r && r.some((b) => b !== 0);
}

function Step({ done, label }: { done: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className={`inline-block h-2.5 w-2.5 rounded-full ${done ? "bg-ok" : "bg-line"}`} />
      <span className={done ? "text-fg" : "text-mute"}>{label}</span>
    </div>
  );
}
