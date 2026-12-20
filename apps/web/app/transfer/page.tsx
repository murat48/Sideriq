"use client";
import { useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import { BrowserProvider, Contract, type Eip1193Provider } from "ethers";
import { encodeOrder } from "@sideriq/sdk";
import { Addr, Badge, Button, Card, Field, Input, PageHeader, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { D, LZ } from "@/lib/config";
import { f7, safeP7, ts } from "@/lib/format";
import { allOffers } from "@/lib/protocol";
import { hex, read, tryRead, unhex } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

const S7 = 10_000_000n;
const ARB_SEPOLIA = 421614n;
const ABI = [
  "function quoteSubmit((uint8 ownerType,bytes32 owner,bytes12 instrument,uint8 orderType,uint128 amountIn,uint128 limitPrice,uint128 minOut,uint8 payoffType,uint128 strikeHigh,uint128 strikeLow,uint128 protectQty,uint128 maxPremium,uint64 expiryMin,uint64 expiryMax,uint64 deadline) o,address user,bytes extraOptions) view returns ((uint256 nativeFee,uint256 lzTokenFee))",
  "function submitIntent((uint8 ownerType,bytes32 owner,bytes12 instrument,uint8 orderType,uint128 amountIn,uint128 limitPrice,uint128 minOut,uint8 payoffType,uint128 strikeHigh,uint128 strikeLow,uint128 protectQty,uint128 maxPremium,uint64 expiryMin,uint64 expiryMax,uint64 deadline) o,bytes extraOptions) payable returns (bytes32 orderId,(bytes32 guid,uint64 nonce,(uint256 nativeFee,uint256 lzTokenFee) fee) receipt)",
  "function nextOrderId(address user) view returns (bytes32)",
  "function intents(bytes32) view returns (address user,uint8 status,bool cancelRequested,bytes32 guid,uint64 stellarOrder,uint128 amount,uint64 optionPosition,uint64 lastAckAt)",
];
const EVM_STATUS = ["None", "Sent", "Received", "Funded", "Executed", "Cancelled"];

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

/** Stellar owner as (type, 32 raw bytes): G = ed25519 key, C = contract id. */
function stellarOwner(a: string): [0 | 1, Uint8Array] {
  return a.startsWith("C") ? [1, StrKey.decodeContract(a)] : [0, StrKey.decodeEd25519PublicKey(a)];
}

export default function Transfer() {
  const w = useWallet();
  const tx = useTx();
  const evm = useAsync(async () => {
    const r = await fetch("/api/deployments?file=arbitrum");
    return (await r.json()) as { intent_gateway?: string; enforced_options?: string } | null;
  }, []);
  const gw = useAsync(async () => ({ count: await read<bigint>(D.gateway, "intent_count"), engine: await read<string>(D.gateway, "engine") }), [], 30_000);
  const offers = useAsync(allOffers, []);
  const [spend, setSpend] = useState("1000");
  const [limit, setLimit] = useState("4000");
  const [lookup, setLookup] = useState("");
  const [sent, setSent] = useState<string | null>(null);

  const offer = (offers.data ?? []).find((o) => o.status[0] === "Open" && Number(o.valid_until) > Date.now() / 1000 + 900 && !o.designated_buyer);
  const amt = safeP7(spend);
  const lim = safeP7(limit);

  function order() {
    if (!w.actor || !amt || !lim || !offer) return null;
    const [ownerType, owner] = stellarOwner(w.actor);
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
      amountIn: amt,
      limitPrice: lim,
      minOut,
      payoffType: offer.payoff[0] === "Put" ? 1 : 2,
      strikeHigh: offer.payoff[1],
      strikeLow: offer.payoff[0] === "Put" ? 0n : offer.payoff[2],
      protectQty,
      maxPremium: premium + premium / 50n + 1n,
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
        fundingRef: new Uint8Array(32),
        refundTo: new Uint8Array(32),
        policyHash: new Uint8Array(32),
      })
    : null;

  async function submit() {
    const addr = evm.data?.intent_gateway;
    if (!o || !addr) return;
    await tx.run(async (st) => {
      if (!window.ethereum) throw new Error("No EVM wallet found (install MetaMask or similar).");
      st("Connecting EVM wallet…");
      const provider = new BrowserProvider(window.ethereum);
      await provider.send("eth_requestAccounts", []);
      const net = await provider.getNetwork();
      if (net.chainId !== ARB_SEPOLIA) {
        await provider.send("wallet_switchEthereumChain", [{ chainId: "0x66eee" }]);
      }
      const signer = await provider.getSigner();
      const c = new Contract(addr, ABI, signer);
      st("Quoting LayerZero fee…");
      const fee = await c.quoteSubmit(o, await signer.getAddress(), "0x");
      const orderId: string = await c.nextOrderId(await signer.getAddress());
      st("Confirm submitIntent in your EVM wallet…");
      const t = await c.submitIntent(o, "0x", { value: fee.nativeFee });
      st("Waiting for Arbitrum Sepolia confirmation…");
      await t.wait();
      setSent(orderId);
      setLookup(orderId);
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
    if (evm.data?.intent_gateway && window.ethereum) {
      try {
        const c = new Contract(evm.data.intent_gateway, ABI, new BrowserProvider(window.ethereum));
        evmState = await c.intents(lookup);
      } catch {
        /* wallet not on Arbitrum Sepolia */
      }
    }
    return { stellar, ack, evmState: evmState as null | { status: bigint; stellarOrder: bigint; optionPosition: bigint } };
  }, [lookup, evm.data?.intent_gateway], 15_000);

  const deployed = !!evm.data?.intent_gateway;

  return (
    <>
      <PageHeader
        title="Cross-chain intents (LayerZero V2)"
        sub="Submit a Protected Order from Arbitrum Sepolia. The EVM gateway sends a 313-byte authenticated intent over LayerZero V2 to the SIDERIQ gateway OApp on Stellar, which records it, funds it on Stellar, hands it to the order engine and acknowledges the result back over LayerZero."
      />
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

      <div className="mt-4 rounded-md border border-gold/40 bg-gold/5 p-3 text-sm text-gold">
        Testnet funding model: no tokens move from Arbitrum. USDT0 is not available on these testnets, and SIDERIQ does not mint a stand-in and
        call it USDT0. The intent carries fundingRef = 0, and a keeper funds the Stellar side from a labelled TESTUSD test escrow via
        <span className="font-mono"> fund_intent</span>. In production the fundingRef would bind a verified USDT0 OFT receipt.
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="1. Compose intent">
          <div className="space-y-3">
            <Field label="Stellar owner (receives TGOLD + protection)" hint={w.actAs === "smart" ? "ML-DSA smart account" : "connect Freighter or create a smart account"}>
              <Input readOnly value={w.actor ?? ""} placeholder="connect Freighter" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Spend (TESTUSD)">
                <Input value={spend} onChange={(e) => setSpend(e.target.value)} />
              </Field>
              <Field label="Limit price">
                <Input value={limit} onChange={(e) => setLimit(e.target.value)} />
              </Field>
            </div>
            <p className="text-sm text-mute">
              Protection: {offer ? <>offer #{String(offer.id)}, expiry {ts(offer.expiry)}</> : "no open offer with enough remaining validity"}
            </p>
          </div>
          {preview && (
            <div className="mt-3">
              <div className="mb-1 text-xs uppercase tracking-wider text-mute">Payload v1 ({preview.length} bytes, orderId assigned on-chain)</div>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-ink p-2 font-mono text-[10px] text-ice/80">{hex(preview)}</pre>
            </div>
          )}
          <div className="mt-4 flex items-center gap-3">
            <Button onClick={submit} disabled={!deployed || !o || tx.busy}>Submit from Arbitrum Sepolia</Button>
            {!deployed && <Badge tone="warn">EVM side not deployed yet</Badge>}
          </div>
          <TxStatus s={tx} />
        </Card>

        <Card title="2. Track intent">
          <Field label="Order id (bytes32)">
            <Input value={lookup} onChange={(e) => setLookup(e.target.value.trim())} placeholder="0x…" />
          </Field>
          {sent && <p className="mt-2 text-xs text-mute">Sent {sent.slice(0, 18)}…. LayerZero delivery to Stellar typically takes minutes on testnet.</p>}
          {status.data && (
            <div className="mt-4 space-y-2 text-sm">
              <Step done={!!status.data.evmState && status.data.evmState.status >= 1n} label="Sent on Arbitrum Sepolia" />
              <Step done={!!status.data.stellar} label={`Delivered to Stellar gateway${status.data.stellar ? ` (status ${String((status.data.stellar as { status: string[] }).status[0])})` : ""}`} />
              <Step done={!!status.data.ack && status.data.ack[0] >= 2} label="Funded on Stellar (test escrow)" />
              <Step done={!!status.data.ack && status.data.ack[0] === 3} label={`Executed by order engine${status.data.ack?.[3] ? `, option #${status.data.ack[3]}` : ""}`} />
              <Step done={!!status.data.evmState && status.data.evmState.status >= 4n} label={`ACK received on Arbitrum (${status.data.evmState ? EVM_STATUS[Number(status.data.evmState.status)] : "unknown"})`} />
              {status.data.ack && <p className="text-xs text-mute">Stellar ACK status {status.data.ack[0]}, engine order #{String(status.data.ack[1])}, amount {f7(status.data.ack[2])}</p>}
            </div>
          )}
          <p className="mt-4 text-xs text-mute">
            Security: the Stellar gateway accepts messages only from the LayerZero endpoint for the configured peer (Arbitrum Sepolia gateway), dedupes by GUID
            and rejects malformed payloads by recording them, never panicking. Source-chain users cannot move Stellar funds they do not own: execution
            outputs and refunds go only to the Stellar owner named in the intent.
          </p>
        </Card>
      </div>
    </>
  );
}

function Step({ done, label }: { done: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className={`inline-block h-2.5 w-2.5 rounded-full ${done ? "bg-emerald-400" : "bg-line"}`} />
      <span className={done ? "text-white" : "text-mute"}>{label}</span>
    </div>
  );
}
