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
import { rpc, xdr } from "@stellar/stellar-sdk";
import { addr, buildTx, cliKeypair, deployments, evidence, explorer, i128, invokeOp, sendAndWait, server } from "./lib.ts";

const d = deployments();
const srcTx = process.argv[2];
if (!/^0x[0-9a-fA-F]{64}$/.test(srcTx ?? "")) throw new Error("usage: lz-compose.ts 0x<source tx hash>");
const keeper = cliKeypair(process.env.KEEPER ?? "sideriq-keeper");
const SD_TO_LD = 10n; // TESTUSD: 7 local decimals, 6 shared

const r = await fetch(`https://scan-testnet.layerzero-api.com/v1/messages/tx/${srcTx}`).then((x) => x.json());
const m = (r.data ?? []).find((x: any) => x.pathway?.dstEid === 40600);
if (!m) throw new Error("OFT message to Stellar not found on LayerZero Scan");
const hex = (s: string) => Buffer.from(s.replace(/^0x/, ""), "hex");
const pkt = hex(m.source.tx.payload);
if (pkt.length <= 40) throw new Error("this OFT packet carries no compose message");
const amountSD = pkt.readBigUInt64BE(32);
const composeFromAndMsg = pkt.subarray(40);
const head = Buffer.alloc(8 + 4 + 16);
head.writeBigUInt64BE(BigInt(m.pathway.nonce), 0);
head.writeUInt32BE(m.pathway.srcEid, 8);
const amountLD = amountSD * SD_TO_LD;
head.writeBigUInt64BE(amountLD >> 64n, 12);
head.writeBigUInt64BE(amountLD & ((1n << 64n) - 1n), 20);
const message = Buffer.concat([head, composeFromAndMsg]);
const guid = hex(m.guid);

const args = [
  addr(keeper.publicKey()),
  addr(d.testusd_oft),
  xdr.ScVal.scvBytes(guid),
  xdr.ScVal.scvU32(0),
  xdr.ScVal.scvBytes(message),
  xdr.ScVal.scvBytes(Buffer.alloc(0)),
  i128(0n),
];
const tx = await buildTx(keeper, invokeOp(d.gateway, "lz_compose", args));
const sim = await server.simulateTransaction(tx);
if (!rpc.Api.isSimulationSuccess(sim)) {
  throw new Error("simulation failed (is the OFT lz_receive delivered yet? see lz-deliver.ts with RECEIVER=testusd_oft): " + (sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]);
}
const a = rpc.assembleTransaction(tx, sim).build();
a.sign(keeper);
const { hash } = await sendAndWait(a);
console.log("lz_compose executed ->", explorer(hash));
evidence({ kind: "stellar_lz_compose_manual", src_tx: srcTx, guid: "0x" + guid.toString("hex"), tx: hash, amount_ld: amountLD.toString() });
