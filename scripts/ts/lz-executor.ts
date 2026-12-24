/**
 * Delivers verified LayerZero messages to Stellar when the default executor does not.
 *
 * The executor's gas budget is fixed when an order is sent. If testnet storage rent rises, or an
 * entry has to renew its lifetime in that very call, the budget is too small, the executor stops
 * and the order would wait. Execution is permissionless in LayerZero V2: the endpoint accepts only
 * the exact message its verifiers (DVNs) confirmed, once. So anyone may pay for it, and nobody can
 * change it. lz-deliver.ts and lz-compose.ts do the same by hand for one transaction.
 */
import { rpc, xdr } from "@stellar/stellar-sdk";
import { addr, deployments, explorer, i128, sendAndWait, struct, u64 } from "./lib.ts";
import type { Keeper } from "./keeper-core.ts";

const d = deployments();
const SCAN = "https://scan-testnet.layerzero-api.com/v1/messages";
const STELLAR_EID = 40600;
const SD_TO_LD = 10n; // TESTUSD: 7 local decimals, 6 shared
const MAX_FEE_XLM = 30;
const hex = (s: string) => Buffer.from(s.replace(/^0x/, ""), "hex");
const bytes = (b: Buffer) => xdr.ScVal.scvBytes(b);

export interface LzMessage {
  pathway: { srcEid: number; dstEid: number; nonce: number; sender: { address: string }; receiver?: { address?: string } };
  guid: string;
  source: { tx: { txHash: string; payload: string; blockTimestamp: number } };
  verification?: { dvn?: { status?: string }; sealer?: { status?: string } };
}

export async function messagesOf(path: string): Promise<LzMessage[]> {
  const r = await fetch(`${SCAN}/${path}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`LayerZero Scan: HTTP ${r.status}`);
  return (((await r.json()) as { data?: LzMessage[] }).data ?? []).filter((m) => m.pathway?.dstEid === STELLAR_EID);
}

export function receiveArgs(m: LzMessage, payer: string): xdr.ScVal[] {
  const sender = hex(m.pathway.sender.address);
  return [
    addr(payer),
    struct({ nonce: u64(BigInt(m.pathway.nonce)), sender: bytes(Buffer.concat([Buffer.alloc(32 - sender.length), sender])), src_eid: xdr.ScVal.scvU32(m.pathway.srcEid) }),
    bytes(hex(m.guid)), bytes(hex(m.source.tx.payload)), bytes(Buffer.alloc(0)), i128(0n),
  ];
}

/** OFT packet: to(32) amount_sd(8) compose_from(32) compose_msg. The Stellar OFT queues nonce | src_eid | amount_ld | the rest. */
export function composeArgs(m: LzMessage, payer: string): { args: xdr.ScVal[]; amount: bigint } {
  const pkt = hex(m.source.tx.payload);
  if (pkt.length <= 40) throw new Error("this OFT packet carries no compose message");
  const amount = pkt.readBigUInt64BE(32) * SD_TO_LD;
  const head = Buffer.alloc(8 + 4 + 16);
  head.writeBigUInt64BE(BigInt(m.pathway.nonce), 0);
  head.writeUInt32BE(m.pathway.srcEid, 8);
  head.writeBigUInt64BE(amount >> 64n, 12);
  head.writeBigUInt64BE(amount & ((1n << 64n) - 1n), 20);
  return { args: [addr(payer), addr(d.testusd_oft), bytes(hex(m.guid)), xdr.ScVal.scvU32(0), bytes(Buffer.concat([head, pkt.subarray(40)])), bytes(Buffer.alloc(0)), i128(0n)], amount };
}

/** The order id inside a funded intent (payload v1: version, kind, order id), or null for another kind of packet. */
export function orderIdOf(m: LzMessage): string | null {
  const msg = hex(m.source.tx.payload).subarray(72);
  return msg.length >= 34 && msg[0] === 1 && msg[1] === 1 ? msg.subarray(2, 34).toString("hex") : null;
}

const finished = new Set<string>();
const tries = new Map<string, number>();

/** Finds funded orders from Arbitrum that were verified over a minute ago but never opened on Stellar, and delivers them. */
export async function rescueRound(k: Keeper, oftOnArbitrum: string, log: (m: string) => void) {
  const now = Date.now() / 1000;
  for (const m of await messagesOf(`oapp/40231/${oftOnArbitrum}?limit=20`)) {
    const order = orderIdOf(m);
    const age = now - m.source.tx.blockTimestamp;
    // the default executor gets 90 seconds; orders are open for an hour, so older ones are only refunded
    if (!order || finished.has(m.guid) || age < 90 || age > 3 * 86400 || m.verification?.dvn?.status !== "SUCCEEDED") continue;
    if (await k.intent(order)) {
      finished.add(m.guid);
      continue;
    }
    const n = (tries.get(m.guid) ?? 0) + 1;
    tries.set(m.guid, n);
    if (n > 20) finished.add(m.guid); // e.g. refused and refunded by the gateway
    const send = async (contract: string, fn: string, args: xdr.ScVal[]) => {
      const s = await k.sim(contract, fn, args);
      const ok = s.s as rpc.Api.SimulateTransactionSuccessResponse;
      const fee = Number(ok.minResourceFee) / 1e7;
      if (fee > MAX_FEE_XLM) throw new Error(`network fee ${fee.toFixed(0)} XLM is too high`);
      const tx = rpc.assembleTransaction(s.tx, ok).build();
      tx.sign(k.kp);
      log(`order 0x${order.slice(0, 10)}…: the LayerZero executor did not finish, ran ${fn} for ${fee.toFixed(2)} XLM -> ${explorer((await sendAndWait(tx)).hash)}`);
    };
    // the first step may already be done: then its simulation fails and only the second one is left
    let first = "";
    await send(d.testusd_oft, "lz_receive", receiveArgs(m, k.kp.publicKey())).catch((e) => (first = (e as Error).message));
    await send(d.gateway, "lz_compose", composeArgs(m, k.kp.publicKey()).args).catch((e) => log(`order 0x${order.slice(0, 10)}…: not delivered yet (${(first || (e as Error).message).slice(0, 140)})`));
  }
}
