"use client";
import { useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import { Contract } from "ethers";
import { encodeOrder } from "@sideriq/sdk";
import { Addr, Advanced, Badge, Button, Card, Field, Input, PageHeader, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { D, LZ } from "@/lib/config";
import { f7, safeP7, ts } from "@/lib/format";
import { allOffers } from "@/lib/protocol";
import { hex, read, tryRead, unhex } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { ARB_SEPOLIA, arbRead, evmBalances, useEvmWallet } from "@/lib/evm";
import { accountStatus } from "@/lib/onboard";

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
  const offers = useAsync(allOffers, []);
  const [spend, setSpend] = useState("1000");
  const [limit, setLimit] = useState("4000");
  const [lookup, setLookup] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [funded, setFunded] = useState(true);
  const [ownerInput, setOwnerInput] = useState("");
  const bal = useAsync(async () => (ev.address ? evmBalances(ev.address, evm.data?.testusd_oft) : null), [ev.address, evm.data?.testusd_oft], 20_000);

  // Stellar account that receives the gold + protection: typed in, or the connected Stellar wallet.
  const ownerAddr = (ownerInput.trim() || w.actor) ?? null;
  const ownerValid = !!ownerAddr && (StrKey.isValidEd25519PublicKey(ownerAddr) || StrKey.isValidContract(ownerAddr));
  const ownerSt = useAsync(async () => (ownerValid && ownerAddr!.startsWith("G") ? accountStatus(ownerAddr!) : null), [ownerAddr, ownerValid], 30_000);
  const ownerProblem = !ownerAddr
    ? "Connect a Stellar wallet or paste a Stellar address."
    : !ownerValid
      ? "Not a valid Stellar address (G… or C…)."
      : ownerSt.data && !ownerSt.data.exists
        ? "This Stellar account does not exist yet: fund it with test XLM (home page, step 2)."
        : ownerSt.data && !ownerSt.data.trust.TGOLD
          ? "This Stellar account cannot receive TGOLD yet: enable the test tokens (home page, step 3)."
          : null;

  const offer = (offers.data ?? []).find((o) => o.status[0] === "Open" && Number(o.valid_until) > Date.now() / 1000 + 900 && !o.designated_buyer);
  const amt = safeP7(spend);
  const lim = safeP7(limit);

  function order() {
    if (!ownerAddr || !ownerValid || !amt || !lim || !offer) return null;
    const [ownerType, owner] = stellarOwner(ownerAddr);
    const minOut = (amt * S7 * 99n) / (lim * 100n); // at least 99% of what the limit price implies
    const protectQty = minOut;
    const premium = (protectQty * offer.premium_per_unit + S7 - 1n) / S7;
    const inst = new Uint8Array(12);
    inst.set(new TextEncoder().encode("TGOLD"));
    return {
      ownerType,
      owner: "0x" + hex(owner),
      instrument: "0x" + hex(inst),
      orderType: 2,
      amountIn: up10(amt),
      limitPrice: lim,
      minOut,
      payoffType: offer.payoff[0] === "Put" ? 1 : 2,
      strikeHigh: offer.payoff[1],
      strikeLow: offer.payoff[0] === "Put" ? 0n : offer.payoff[2],
      protectQty,
      maxPremium: up10(premium + premium / 50n + 1n),
      expiryMin: offer.expiry,
      expiryMax: offer.expiry,
      deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
    };
  }
  const o = order();
  const preview = o
    ? encodeOrder({
        orderId: new Uint8Array(32),
        ownerType: o.ownerType,
        owner: unhex(o.owner),
        instrument: "TGOLD",
        orderType: 2,
        amountIn: o.amountIn,
        limitPrice: o.limitPrice,
        minOut: o.minOut,
        payoffType: o.payoffType as 1 | 2,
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
          await (await token.approve(addr, escrow)).wait();
        }
        st("Quoting LayerZero fee (OFT transfer + compose)…");
        const fee = await c.quoteFundedSubmit(o, me, "0x");
        st("Confirm submitFundedIntent in your EVM wallet…");
        t = await c.submitFundedIntent(o, "0x", { value: fee.nativeFee });
      } else {
        st("Quoting LayerZero fee…");
        const fee = await c.quoteSubmit(o, me, "0x");
        st("Confirm submitIntent in your EVM wallet…");
        t = await c.submitIntent(o, "0x", { value: fee.nativeFee });
      }
      st("Waiting for Arbitrum Sepolia confirmation…");
      await t.wait();
      setSent(orderId);
      setLookup(orderId);
      bal.refresh();
      return { hash: t.hash };
    });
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
        title="Order from another chain"
        sub="Pay with TESTUSD on Arbitrum Sepolia from MetaMask. Your order and its funds travel to Stellar through LayerZero, gold and protection are bought there for your Stellar account, and the result comes back."
      />

      <Card title="Connect your wallets" className="mb-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div className={`rounded-lg border p-4 ${ev.address && ev.onArbSepolia ? "border-emerald-400/30 bg-emerald-400/5" : "border-line"}`}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium text-white">Pay from: MetaMask (Arbitrum Sepolia)</div>
                <div className="text-xs text-mute">Signs the order and pays TESTUSD + the LayerZero fee in ETH.</div>
              </div>
              {ev.address ? (
                <button onClick={ev.disconnect} title="Disconnect" className="rounded-md border border-line px-2 py-1 font-mono text-xs text-ice hover:border-ice">
                  {ev.address.slice(0, 6)}…{ev.address.slice(-4)}
                </button>
              ) : (
                <Button onClick={ev.connect} disabled={ev.connecting}>
                  {ev.connecting ? "Check MetaMask…" : "Connect MetaMask"}
                </Button>
              )}
            </div>
            {ev.installed === false && !ev.address && (
              <p className="mt-2 text-xs text-amber-300">
                MetaMask not detected.{" "}
                <a className="underline" href="https://metamask.io/download/" target="_blank" rel="noreferrer">
                  Install it
                </a>
                , then reload this page.
              </p>
            )}
            {ev.address && !ev.onArbSepolia && (
              <div className="mt-2 flex items-center gap-2 text-xs text-amber-300">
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
                  {bal.data && bal.data.eth === 0n && (
                    <a className="text-xs text-ice underline" href={ARB_SEPOLIA.faucets} target="_blank" rel="noreferrer">
                      Get test ETH
                    </a>
                  )}
                </div>
                <div>
                  <div className="text-xs text-mute">TESTUSD</div>
                  <div className="font-mono">{bal.data ? f7(bal.data.usd) : "…"}</div>
                  {bal.data && bal.data.usd === 0n && <span className="text-xs text-mute">none on Arbitrum yet</span>}
                </div>
              </div>
            )}
            {ev.error && <p className="mt-2 break-words text-xs text-rose-300">{ev.error}</p>}
          </div>

          <div className={`rounded-lg border p-4 ${ownerValid && !ownerProblem ? "border-emerald-400/30 bg-emerald-400/5" : "border-line"}`}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium text-white">Receive on: your Stellar account</div>
                <div className="text-xs text-mute">Gets the TGOLD and the protection. Connect a Stellar wallet or paste an address.</div>
              </div>
              {!w.address && (
                <Button kind="ghost" onClick={w.connect} disabled={w.connecting}>
                  {w.connecting ? "Connecting…" : "Connect Stellar wallet"}
                </Button>
              )}
            </div>
            <div className="mt-3">
              <Input value={ownerInput} placeholder={w.actor ?? "G… or C… Stellar address"} onChange={(e) => setOwnerInput(e.target.value)} />
              <p className="mt-1 text-xs text-mute">
                {ownerInput.trim()
                  ? "Using the pasted address."
                  : w.actor
                    ? `Using your connected ${w.actAs === "smart" ? "ML-DSA smart account" : (w.walletName ?? "Stellar wallet")}.`
                    : ""}
              </p>
              {ownerProblem && <p className="mt-1 text-xs text-amber-300">{ownerProblem}</p>}
            </div>
          </div>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="1. Send your order">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Spend (TESTUSD on Arbitrum)">
                <Input value={spend} onChange={(e) => setSpend(e.target.value)} />
              </Field>
              <Field label="Max price per oz">
                <Input value={limit} onChange={(e) => setLimit(e.target.value)} />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={funded} onChange={(e) => setFunded(e.target.checked)} disabled={!evm.data?.testusd_oft} />
              Send the funds with the order (recommended)
              {!evm.data?.testusd_oft && <Badge tone="warn">OFT not deployed</Badge>}
            </label>
            <p className="text-sm text-mute">
              Protection: {offer ? <>until {ts(offer.expiry)}</> : "no protection offer is open long enough right now"}
            </p>
          </div>
          <div className="mt-4 flex items-center gap-3">
            {ev.address ? (
              <Button onClick={submit} disabled={!deployed || !o || !!ownerProblem || tx.busy || (funded && !evm.data?.testusd_oft)}>
                {funded ? "Send order + funds" : "Send order (test escrow funding)"}
              </Button>
            ) : (
              <Button onClick={ev.connect} disabled={ev.connecting}>
                Connect MetaMask to send
              </Button>
            )}
            {!deployed && <Badge tone="warn">EVM side not deployed yet</Badge>}
          </div>
          {funded && o && bal.data && bal.data.usd < o.amountIn + o.maxPremium && (
            <p className="mt-2 text-sm text-amber-300">
              Not enough TESTUSD on Arbitrum Sepolia: this order needs about {f7(o.amountIn + o.maxPremium)}, you have {f7(bal.data.usd)}. Lower the amount, or bridge
              TESTUSD from Stellar first.
            </p>
          )}
          <TxStatus s={tx} />
          {preview && (
            <Advanced title={`Message payload (${preview.length} bytes)`}>
              <p className="text-xs text-mute">Payload v1; the order id is assigned on-chain.</p>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-ink p-2 font-mono text-[10px] text-ice/80">{hex(preview)}</pre>
            </Advanced>
          )}
        </Card>

        <Card title="2. Track it">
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
            value={deployed ? <span className="text-base">deployed</span> : <span className="text-base text-amber-300">not deployed</span>}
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
      <span className={`inline-block h-2.5 w-2.5 rounded-full ${done ? "bg-emerald-400" : "bg-line"}`} />
      <span className={done ? "text-white" : "text-mute"}>{label}</span>
    </div>
  );
}
