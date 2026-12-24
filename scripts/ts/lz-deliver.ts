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
import { rpc } from "@stellar/stellar-sdk";
import { buildTx, cliKeypair, deployments, explorer, invokeOp, sendAndWait, server } from "./lib.ts";
import { messagesOf, receiveArgs } from "./lz-executor.ts";

const d = deployments();
const srcTx = process.argv[2];
if (!/^0x[0-9a-fA-F]{64}$/.test(srcTx ?? "")) throw new Error("usage: lz-deliver.ts 0x<source tx hash>");
const keeper = cliKeypair(process.env.KEEPER ?? "sideriq-keeper");

const receiverKey = process.env.RECEIVER ?? "gateway";
const receiver = d[receiverKey];
if (!receiver) throw new Error(`no ${receiverKey} in deployments`);

const all = await messagesOf(`tx/${srcTx}`);
const m = all.find((x) => (x.pathway.receiver?.address ?? "").toUpperCase() === receiver) ?? all[0];
if (!m) throw new Error("message not found on LayerZero Scan");
if (m.verification?.dvn?.status !== "SUCCEEDED") throw new Error("message not yet verified by DVNs: " + m.verification?.dvn?.status);

const args = receiveArgs(m, keeper.publicKey());
const tx = await buildTx(keeper, invokeOp(receiver, "lz_receive", args));
const sim = await server.simulateTransaction(tx);
if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("simulation failed: " + (sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]);
console.log("resource fee (stroops):", sim.minResourceFee);
const a = rpc.assembleTransaction(tx, sim).build();
a.sign(keeper);
const { hash } = await sendAndWait(a);
console.log("lz_receive delivered ->", explorer(hash));
