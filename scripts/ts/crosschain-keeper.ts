/**
 * Stellar-side keeper for one cross-chain intent:
 *   1. wait until LayerZero delivers the intent to the SIDERIQ gateway
 *   2. fund it: OFT-funded intents arrive already Funded (lz_compose bound the
 *      bridged TESTUSD); message-only intents are funded from the labelled
 *      TESTUSD test escrow (`fund_intent`)
 *   3. execute the engine order (spot + matching option offer, atomically)
 *   4. send the ACK back to Arbitrum Sepolia over LayerZero (`send_ack`)
 * Every step is permissionless or keeper-authorized and fully checked on-chain.
 *
 *   ADAPTER=soroswap_adapter|aquarius_adapter|test_amm \
 *   node --experimental-strip-types scripts/ts/crosschain-keeper.ts 0x<orderId> [offerId]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { ROOT, addr, buildTx, cliKeypair, deployments, explorer, invokeOp, sendAndWait, server, struct, u64 } from "./lib.ts";

const d = deployments();
const orderHex = (process.argv[2] ?? "").replace(/^0x/, "");
if (!/^[0-9a-f]{64}$/i.test(orderHex)) throw new Error("usage: crosschain-keeper.ts 0x<orderId 32 bytes> [offerId]");
const offerArg = process.argv[3];
const adapterKey = process.env.ADAPTER ?? "soroswap_adapter";
const adapter = d[adapterKey];
if (!adapter) throw new Error(`no ${adapterKey} in deployments`);
const keeper = cliKeypair(process.env.KEEPER ?? "sideriq-keeper");
const orderId = xdr.ScVal.scvBytes(Buffer.from(orderHex, "hex"));
const i128 = (v: bigint) => xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: xdr.Int64.fromString((v >> 64n).toString()), lo: xdr.Uint64.fromString((v & ((1n << 64n) - 1n)).toString()) }));

const OUT = join(ROOT, "deployments", "crosschain-evidence.json");
function evidence(e: Record<string, unknown>) {
  const list = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : [];
  list.push({ at: new Date().toISOString(), order_id: "0x" + orderHex, ...e });
  writeFileSync(OUT, JSON.stringify(list, null, 2, ) + "\n");
}

async function sim(contract: string, fn: string, args: xdr.ScVal[]) {
  const tx = await buildTx(keeper, invokeOp(contract, fn, args));
  const s = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  return { tx, s, value: s.result?.retval ? scValToNative(s.result.retval) : undefined };
}
async function send(contract: string, fn: string, args: xdr.ScVal[]) {
  const { tx, s, value } = await sim(contract, fn, args);
  const a = rpc.assembleTransaction(tx, s).build();
  a.sign(keeper);
  const { hash } = await sendAndWait(a);
  console.log(`${fn} -> ${explorer(hash)}`);
  return { hash, value };
}

// 1. wait for delivery ----------------------------------------------------------
console.log("waiting for LayerZero delivery to", d.gateway);
let intent: Record<string, unknown> | undefined;
for (let i = 0; i < 240; i++) {
  intent = (await sim(d.gateway, "intent", [orderId])).value as Record<string, unknown> | undefined;
  if (intent) break;
  await new Promise((r) => setTimeout(r, 15_000));
}
if (!intent) throw new Error("intent not delivered within 60 minutes");
console.log("delivered: guid", Buffer.from(intent.guid as Uint8Array).toString("hex"), "status", intent.status);
evidence({ kind: "stellar_intent_delivered", guid: "0x" + Buffer.from(intent.guid as Uint8Array).toString("hex"), owner: intent.owner, escrow: String(intent.escrow_amount) });

// 2. fund ----------------------------------------------------------------------------
let engineOrder: bigint;
if ((intent.status as string[])[0] === "Delivered") {
  const f = await send(d.gateway, "fund_intent", [addr(keeper.publicKey()), orderId]);
  engineOrder = BigInt(f.value as bigint);
  evidence({ kind: "stellar_fund_intent", tx: f.hash, engine_order: engineOrder.toString(), funding: "pre-funded TESTUSD test escrow" });
} else {
  engineOrder = BigInt(intent.engine_order as bigint);
}

// 3. execute ---------------------------------------------------------------------------
const order = (await sim(d.order_engine, "order", [u64(engineOrder)])).value as { status: string[]; kind: unknown[] };
if (order.status[0] === "Open") {
  let offerId = offerArg ? BigInt(offerArg) : null;
  if (offerId === null) {
    // pick the first open offer matching the intent's exact payoff and expiry window
    const terms = order.kind[1] as { payoff: unknown[]; expiry_min: bigint; expiry_max: bigint };
    const [nOffers] = (await sim(d.options_market, "counts", [])).value as [bigint, bigint];
    for (let id = 1n; id <= nOffers && offerId === null; id++) {
      const o = (await sim(d.options_market, "offer", [u64(id)])).value as { status: string[]; payoff: unknown[]; expiry: bigint };
      if (o.status[0] === "Open" && JSON.stringify(o.payoff, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) === JSON.stringify(terms.payoff, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) && o.expiry >= terms.expiry_min && o.expiry <= terms.expiry_max) offerId = id;
    }
    if (offerId === null) throw new Error("no matching open offer for this intent");
  }
  const e = await send(d.order_engine, "execute", [u64(engineOrder), addr(adapter), u64(offerId)]);
  const r = e.value as Record<string, bigint>;
  evidence({ kind: "stellar_execute", tx: e.hash, venue: adapterKey, engine_order: engineOrder.toString(), offer_id: offerId.toString(), spent: String(r.spent), received: String(r.received), option_position: String(r.option_position), premium: String(r.premium) });
}

// 4. ACK -----------------------------------------------------------------------------------
const status = (await sim(d.gateway, "ack_status", [orderId])).value as [number, bigint, bigint, bigint];
const fee = (await sim(d.gateway, "quote_ack", [orderId, xdr.ScVal.scvBytes(Buffer.alloc(0)), xdr.ScVal.scvBool(false)])).value as { native_fee: bigint; zro_fee: bigint };
console.log("ACK status", status[0], "fee (stroops XLM)", fee.native_fee.toString());
const ack = await send(d.gateway, "send_ack", [
  addr(keeper.publicKey()),
  orderId,
  xdr.ScVal.scvBytes(Buffer.alloc(0)),
  struct({ native_fee: i128(BigInt(fee.native_fee)), zro_fee: i128(BigInt(fee.zro_fee)) }),
]);
evidence({ kind: "stellar_send_ack", tx: ack.hash, ack_status: status[0], lz_fee_stroops: fee.native_fee.toString() });
console.log("ACK sent. Track it on https://testnet.layerzeroscan.com and in the EVM gateway's intents(orderId).");
