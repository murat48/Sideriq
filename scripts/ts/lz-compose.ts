/**
 * Execute a queued OFT compose on the SIDERIQ Stellar gateway ourselves
 * (`lz_compose` is permissionless: the endpoint's `clear_compose` accepts only
 * the exact message the OFT queued, once). Use it when the default executor
 * does not run the compose. The compose message is rebuilt from the source
 * packet exactly as the Stellar OFT encodes it:
 *   nonce u64 | src_eid u32 | amount_ld i128 | compose_from bytes32 | compose_msg   (big-endian)
 *
 *   node --experimental-strip-types scripts/ts/lz-compose.ts <source tx hash>
 */
import { rpc } from "@stellar/stellar-sdk";
import { buildTx, cliKeypair, deployments, evidence, explorer, invokeOp, sendAndWait, server } from "./lib.ts";
import { composeArgs, messagesOf } from "./lz-executor.ts";

const d = deployments();
const srcTx = process.argv[2];
if (!/^0x[0-9a-fA-F]{64}$/.test(srcTx ?? "")) throw new Error("usage: lz-compose.ts 0x<source tx hash>");
const keeper = cliKeypair(process.env.KEEPER ?? "sideriq-keeper");

const m = (await messagesOf(`tx/${srcTx}`))[0];
if (!m) throw new Error("OFT message to Stellar not found on LayerZero Scan");
const { args, amount } = composeArgs(m, keeper.publicKey());
const tx = await buildTx(keeper, invokeOp(d.gateway, "lz_compose", args));
const sim = await server.simulateTransaction(tx);
if (!rpc.Api.isSimulationSuccess(sim)) {
  throw new Error("simulation failed (is the OFT lz_receive delivered yet? see lz-deliver.ts with RECEIVER=testusd_oft): " + (sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]);
}
const a = rpc.assembleTransaction(tx, sim).build();
a.sign(keeper);
const { hash } = await sendAndWait(a);
console.log("lz_compose executed ->", explorer(hash));
evidence({ kind: "stellar_lz_compose_manual", src_tx: srcTx, guid: m.guid, tx: hash, amount_ld: amount.toString() });
