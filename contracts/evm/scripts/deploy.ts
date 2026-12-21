/**
 * Deploy SideriqIntentGateway to Arbitrum Sepolia and wire it to the SIDERIQ
 * Stellar gateway. Requires EVM_DEPLOYER_KEY in the environment (never in files
 * under version control). Writes deployments/arbitrum-sepolia.json.
 */
import { ethers, network } from "hardhat";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { StrKey } from "@stellar/stellar-sdk";

const ROOT = join(__dirname, "..", "..", "..");
const ENDPOINT = process.env.LZ_EVM_ENDPOINT ?? "0x6EDCE65403992e310A62460808c4b910D972f10f"; // EndpointV2, Arbitrum Sepolia (eid 40231)
const STELLAR_EID = Number(process.env.STELLAR_EID ?? 40600);
const STELLAR_GAS = BigInt(process.env.LZ_STELLAR_GAS ?? 400_000); // 200_000 measured too low for Stellar (executor budget exceeded)

function type3LzReceive(gas: bigint): string {
  return "0x0003" + "01" + "0011" + "01" + gas.toString(16).padStart(32, "0");
}

async function main() {
  const stellar = JSON.parse(readFileSync(join(ROOT, "deployments", "testnet.json"), "utf8"));
  const peer = "0x" + Buffer.from(StrKey.decodeContract(stellar.gateway)).toString("hex");
  const [deployer] = await ethers.getSigners();
  console.log("deployer", deployer.address, "balance", ethers.formatEther(await ethers.provider.getBalance(deployer.address)));

  const out = join(ROOT, "deployments", "arbitrum-sepolia.json");
  const prev = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {};
  let address: string = prev.intent_gateway;
  if (!address) {
    const f = await ethers.getContractFactory("SideriqIntentGateway");
    const c = await f.deploy(ENDPOINT, deployer.address, STELLAR_EID);
    await c.waitForDeployment();
    address = await c.getAddress();
    console.log("SideriqIntentGateway", address, "tx", c.deploymentTransaction()?.hash);
    prev.deploy_tx = c.deploymentTransaction()?.hash;
  }
  const gw = await ethers.getContractAt("SideriqIntentGateway", address);
  if ((await gw.peers(STELLAR_EID)) !== peer) {
    const tx = await gw.setPeer(STELLAR_EID, peer);
    await tx.wait();
    console.log("setPeer", STELLAR_EID, peer, tx.hash);
    prev.set_peer_tx = tx.hash;
  }
  const opts = type3LzReceive(STELLAR_GAS);
  const tx2 = await gw.setEnforcedOptions([
    { eid: STELLAR_EID, msgType: 1, options: opts },
    { eid: STELLAR_EID, msgType: 2, options: opts },
  ]);
  await tx2.wait();
  console.log("setEnforcedOptions", opts, tx2.hash);
  writeFileSync(out, JSON.stringify({ ...prev, network: network.name, chain_id: 421614, lz_eid: 40231, endpoint: ENDPOINT, intent_gateway: address, stellar_peer: peer, stellar_gateway: stellar.gateway, enforced_options: opts }, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
