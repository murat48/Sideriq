/**
 * v2 on Arbitrum Sepolia: real TESTUSD transfer through LayerZero OFT.
 *   1. deploy SideriqTestUSD (OFT, mint/burn, 7 dp, no mint function);
 *   2. deploy SideriqIntentGateway v2 wired to that OFT (submitFundedIntent);
 *      gateway v1 is kept and recorded as superseded;
 *   3. peers: gateway v2 <-> Stellar gateway v2, OFT <-> Stellar TESTUSD OFT;
 *   4. enforced options: gateway (lzReceive for message-only intents/cancels),
 *      OFT SEND (lzReceive) and SEND_AND_CALL (lzReceive + lzCompose index 0).
 * Requires EVM_DEPLOYER_KEY in the environment. Run after
 * scripts/upgrade-testnet-v2.sh. Updates deployments/arbitrum-sepolia.json.
 */
import { ethers, network } from "hardhat";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { StrKey } from "@stellar/stellar-sdk";

const ROOT = join(__dirname, "..", "..", "..");
const STELLAR_EID = 40600;
// Stellar interprets the executor "gas" as a fee budget. Measured: gateway lz_receive fits 400k;
// OFT lz_receive simulated ~2.75M and lz_compose ~2.99M stroops, so the OFT defaults leave headroom.
const STELLAR_GAS = BigInt(process.env.LZ_STELLAR_GAS ?? 400_000);
const OFT_RECEIVE_GAS = BigInt(process.env.LZ_STELLAR_OFT_GAS ?? 3_000_000);
const COMPOSE_GAS = BigInt(process.env.LZ_STELLAR_COMPOSE_GAS ?? 4_000_000);

const h = (v: bigint, bytes: number) => v.toString(16).padStart(bytes * 2, "0");
const lzReceive = (gas: bigint) => "01" + "0011" + "01" + h(gas, 16);
const lzCompose = (index: number, gas: bigint) => "01" + "0013" + "03" + h(BigInt(index), 2) + h(gas, 16);
const type3 = (...opts: string[]) => "0x0003" + opts.join("");
const contractBytes32 = (c: string) => "0x" + Buffer.from(StrKey.decodeContract(c)).toString("hex");

async function main() {
  const stellar = JSON.parse(readFileSync(join(ROOT, "deployments", "testnet.json"), "utf8"));
  if (!stellar.testusd_oft || !stellar.gateway_v1_superseded) throw new Error("run scripts/upgrade-testnet-v2.sh first");
  const out = join(ROOT, "deployments", "arbitrum-sepolia.json");
  const prev = JSON.parse(readFileSync(out, "utf8"));
  const ENDPOINT: string = prev.endpoint;
  const [deployer] = await ethers.getSigners();
  console.log("deployer", deployer.address, "balance", ethers.formatEther(await ethers.provider.getBalance(deployer.address)), "ETH");

  if (!prev.testusd_oft) {
    const c = await (await ethers.getContractFactory("SideriqTestUSD")).deploy(ENDPOINT, deployer.address);
    await c.waitForDeployment();
    prev.testusd_oft = await c.getAddress();
    prev.testusd_oft_deploy_tx = c.deploymentTransaction()?.hash;
    console.log("SideriqTestUSD", prev.testusd_oft);
  }
  if (!prev.intent_gateway_v1_superseded) {
    prev.intent_gateway_v1_superseded = prev.intent_gateway;
    const c = await (await ethers.getContractFactory("SideriqIntentGateway")).deploy(ENDPOINT, deployer.address, STELLAR_EID, prev.testusd_oft);
    await c.waitForDeployment();
    prev.intent_gateway = await c.getAddress();
    prev.deploy_tx = c.deploymentTransaction()?.hash;
    console.log("SideriqIntentGateway v2", prev.intent_gateway);
  }
  const gw = await ethers.getContractAt("SideriqIntentGateway", prev.intent_gateway);
  const oft = await ethers.getContractAt("SideriqTestUSD", prev.testusd_oft);
  const gwPeer = contractBytes32(stellar.gateway);
  const oftPeer = contractBytes32(stellar.testusd_oft);

  const step = async (label: string, p: Promise<{ wait(): Promise<unknown>; hash: string }>) => {
    const tx = await p;
    await tx.wait();
    console.log(label, tx.hash);
    return tx.hash;
  };
  if ((await gw.peers(STELLAR_EID)) !== gwPeer) prev.set_peer_tx = await step("gateway.setPeer", gw.setPeer(STELLAR_EID, gwPeer));
  if ((await oft.peers(STELLAR_EID)) !== oftPeer) prev.oft_set_peer_tx = await step("oft.setPeer", oft.setPeer(STELLAR_EID, oftPeer));
  const gwOpts = type3(lzReceive(STELLAR_GAS));
  prev.enforced_options_tx = await step("gateway.setEnforcedOptions", gw.setEnforcedOptions([
    { eid: STELLAR_EID, msgType: 1, options: gwOpts },
    { eid: STELLAR_EID, msgType: 2, options: gwOpts },
  ]));
  const sendOpts = type3(lzReceive(OFT_RECEIVE_GAS));
  const sendCallOpts = type3(lzReceive(OFT_RECEIVE_GAS), lzCompose(0, COMPOSE_GAS));
  prev.oft_enforced_options_tx = await step("oft.setEnforcedOptions", oft.setEnforcedOptions([
    { eid: STELLAR_EID, msgType: 1, options: sendOpts },
    { eid: STELLAR_EID, msgType: 2, options: sendCallOpts },
  ]));

  writeFileSync(out, JSON.stringify({
    ...prev,
    network: network.name,
    stellar_peer: gwPeer,
    stellar_gateway: stellar.gateway,
    stellar_testusd_oft: stellar.testusd_oft,
    stellar_oft_peer: oftPeer,
    enforced_options: gwOpts,
    oft_enforced_options: { send: sendOpts, send_and_call: sendCallOpts },
  }, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
