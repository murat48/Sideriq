/**
 * Deliver a LayerZero message that DVNs have already verified on Stellar, by
 * calling the gateway's `lz_receive` ourselves (LayerZero V2 execution is
 * permissionless; the endpoint only clears payloads whose hash was verified).
 * Use it when the default executor fails, e.g. because the enforced gas
 * option was too low for Stellar.
 *
 *   node --experimental-strip-types scripts/ts/lz-deliver.ts <source tx hash>
 *   RECEIVER=testusd_oft node ... lz-deliver.ts <source tx hash>   # OFT packet
 */
import { rpc, xdr } from "@stellar/stellar-sdk";
import { addr, buildTx, cliKeypair, deployments, explorer, invokeOp, sendAndWait, server, struct, u64 } from "./lib.ts";

const d = deployments();
const srcTx = process.argv[2];
if (!/^0x[0-9a-fA-F]{64}$/.test(srcTx ?? "")) throw new Error("usage: lz-deliver.ts 0x<source tx hash>");
const keeper = cliKeypair(process.env.KEEPER ?? "sideriq-keeper");

const receiverKey = process.env.RECEIVER ?? "gateway";
const receiver = d[receiverKey];
if (!receiver) throw new Error(`no ${receiverKey} in deployments`);

const r = await fetch(`https://scan-testnet.layerzero-api.com/v1/messages/tx/${srcTx}`).then((x) => x.json());
const m = (r.data ?? []).find((x: any) => x.pathway?.dstEid === 40600 && (x.pathway?.receiver?.address ?? "").toUpperCase() === receiver) ?? r.data?.[0];
if (!m) throw new Error("message not found on LayerZero Scan");
if (m.verification?.dvn?.status !== "SUCCEEDED") throw new Error("message not yet verified by DVNs: " + m.verification?.dvn?.status);
const hex = (s: string) => Buffer.from(s.replace(/^0x/, ""), "hex");
const sender = hex(m.pathway.sender.address).length === 20 ? Buffer.concat([Buffer.alloc(12), hex(m.pathway.sender.address)]) : hex(m.pathway.sender.address);

const args = [
  addr(keeper.publicKey()),
  struct({ nonce: u64(BigInt(m.pathway.nonce)), sender: xdr.ScVal.scvBytes(sender), src_eid: xdr.ScVal.scvU32(m.pathway.srcEid) }),
  xdr.ScVal.scvBytes(hex(m.guid)),
  xdr.ScVal.scvBytes(hex(m.source.tx.payload)),
  xdr.ScVal.scvBytes(Buffer.alloc(0)),
  xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: xdr.Int64.fromString("0"), lo: xdr.Uint64.fromString("0") })),
];
const tx = await buildTx(keeper, invokeOp(receiver, "lz_receive", args));
const sim = await server.simulateTransaction(tx);
if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("simulation failed: " + (sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]);
console.log("resource fee (stroops):", sim.minResourceFee);
const a = rpc.assembleTransaction(tx, sim).build();
a.sign(keeper);
const { hash } = await sendAndWait(a);
console.log("lz_receive delivered ->", explorer(hash));
