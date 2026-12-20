/**
 * Wire the Stellar gateway to its EVM peer: set_peer(40231, bytes32(evm)) and
 * enforced options for ACK messages. Uses the JS SDK because the Stellar CLI
 * passes `None` for Option<BytesN<32>> arguments (documented LayerZero caveat).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { ROOT, addr, buildTx, cliKeypair, deployments, evidence, explorer, invokeOp, sendAndWait, server, struct, u64 } from "./lib.ts";

const d = deployments();
const evm = JSON.parse(readFileSync(join(ROOT, "deployments", "arbitrum-sepolia.json"), "utf8"));
const EVM_EID = 40231;
const ACK_GAS = BigInt(process.env.LZ_EVM_ACK_GAS ?? 150_000);
const owner = cliKeypair("sideriq-deployer");

const u32 = (n: number) => xdr.ScVal.scvU32(n);
const bytesN = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex.replace(/^0x/, ""), "hex"));
const some = (v: xdr.ScVal) => v; // Option<T>::Some(v) is encoded as v; None as scvVoid

const peer = "0x" + evm.intent_gateway.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const options = "0003" + "01" + "0011" + "01" + ACK_GAS.toString(16).padStart(32, "0");

async function run(fn: string, args: xdr.ScVal[]) {
  const tx = await buildTx(owner, invokeOp(d.gateway, fn, args));
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`${fn}: ${(sim as rpc.Api.SimulateTransactionErrorResponse).error}`);
  const a = rpc.assembleTransaction(tx, sim).build();
  a.sign(owner);
  const { hash } = await sendAndWait(a);
  console.log(fn, explorer(hash));
  return hash;
}

const h1 = await run("set_peer", [u32(EVM_EID), some(bytesN(peer)), addr(owner.publicKey())]);
const param = struct({ eid: u32(EVM_EID), msg_type: u32(1), options: some(bytesN(options)) });
const h2 = await run("set_enforced_options", [xdr.ScVal.scvVec([param]), addr(owner.publicKey())]);
evidence({ kind: "lz_wire_stellar", set_peer_tx: h1, enforced_options_tx: h2, peer, options });
void u64;
