/**
 * Wire the Stellar TESTUSD OFT adapter (LayerZero's unmodified Stellar OFT,
 * LockUnlock over the TESTUSD SAC) to its Arbitrum Sepolia peer:
 *   set_peer(40231, bytes32(SideriqTestUSD)) and enforced options for SEND
 *   (msg_type 1: lzReceive gas on the EVM side).
 * Run after contracts/evm/scripts/deploy-oft.ts has written testusd_oft to
 * deployments/arbitrum-sepolia.json.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { ROOT, addr, buildTx, cliKeypair, deployments, evidence, explorer, invokeOp, sendAndWait, server, struct } from "./lib.ts";

const d = deployments();
const evm = JSON.parse(readFileSync(join(ROOT, "deployments", "arbitrum-sepolia.json"), "utf8"));
if (!d.testusd_oft || !evm.testusd_oft) throw new Error("deploy the Stellar OFT (upgrade-testnet-v2.sh) and the EVM OFT (deploy-oft.ts) first");
const EVM_EID = 40231;
const EVM_GAS = BigInt(process.env.LZ_EVM_OFT_GAS ?? 100_000);
const owner = cliKeypair("sideriq-deployer");

const u32 = (n: number) => xdr.ScVal.scvU32(n);
const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex.replace(/^0x/, ""), "hex"));
const peer = "0x" + evm.testusd_oft.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const options = "0003" + "01" + "0011" + "01" + EVM_GAS.toString(16).padStart(32, "0");

async function run(fn: string, args: xdr.ScVal[]) {
  const tx = await buildTx(owner, invokeOp(d.testusd_oft, fn, args));
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`${fn}: ${(sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  const a = rpc.assembleTransaction(tx, sim).build();
  a.sign(owner);
  const { hash } = await sendAndWait(a);
  console.log(fn, explorer(hash));
  return hash;
}

const h1 = await run("set_peer", [u32(EVM_EID), bytes(peer), addr(owner.publicKey())]);
const param = struct({ eid: u32(EVM_EID), msg_type: u32(1), options: bytes(options) });
const h2 = await run("set_enforced_options", [xdr.ScVal.scvVec([param]), addr(owner.publicKey())]);
evidence({ kind: "oft_wire_stellar", oft: d.testusd_oft, set_peer_tx: h1, enforced_options_tx: h2, peer, options });
