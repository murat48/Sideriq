/**
 * Submit a Universal Protected Order intent from Arbitrum Sepolia to Stellar.
 *
 *   STELLAR_OWNER=G...|C... OFFER_ID=1 SPEND=1000 LIMIT=4000 \
 *   EVM_DEPLOYER_KEY=... npx hardhat run scripts/submit-intent.ts --network arbitrumSepolia
 *
 * Reads the offer from Stellar to build exactly matching protection terms.
 * Prints the bytes32 order id for scripts/ts/crosschain-keeper.ts.
 */
import { ethers } from "hardhat";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { execFileSync } from "child_process";
import { StrKey } from "@stellar/stellar-sdk";

const ROOT = join(__dirname, "..", "..", "..");
const S7 = 10_000_000n;

async function main() {
  const stellar = JSON.parse(readFileSync(join(ROOT, "deployments", "testnet.json"), "utf8"));
  const evm = JSON.parse(readFileSync(join(ROOT, "deployments", "arbitrum-sepolia.json"), "utf8"));
  const owner = process.env.STELLAR_OWNER;
  if (!owner) throw new Error("set STELLAR_OWNER (Stellar G or C address that receives the outputs)");
  const offerId = process.env.OFFER_ID ?? "1";
  const spend = BigInt(Math.round(Number(process.env.SPEND ?? "1000") * 1e7));
  const limit = BigInt(Math.round(Number(process.env.LIMIT ?? "4000") * 1e7));

  const offer = JSON.parse(
    execFileSync("stellar", ["contract", "invoke", "--network", "testnet", "--source", "sideriq-keeper", "--id", stellar.options_market, "--send=no", "--", "offer", "--offer_id", offerId], { encoding: "utf8" }),
  );
  const isPut = "Put" in offer.payoff;
  const [kh, kl] = isPut ? [BigInt(offer.payoff.Put), 0n] : offer.payoff.PutSpread.map((x: string) => BigInt(x));
  const minOut = (spend * S7 * 99n) / (limit * 100n);
  const premium = (minOut * BigInt(offer.premium_per_unit) + S7 - 1n) / S7;
  const inst = Buffer.alloc(12);
  inst.write("TGOLD");
  const order = {
    ownerType: owner.startsWith("C") ? 1 : 0,
    owner: "0x" + Buffer.from(owner.startsWith("C") ? StrKey.decodeContract(owner) : StrKey.decodeEd25519PublicKey(owner)).toString("hex"),
    instrument: "0x" + inst.toString("hex"),
    orderType: 2,
    amountIn: spend,
    limitPrice: limit,
    minOut,
    payoffType: isPut ? 1 : 2,
    strikeHigh: kh,
    strikeLow: kl,
    protectQty: minOut,
    maxPremium: premium + premium / 50n + 1n,
    expiryMin: BigInt(offer.expiry),
    expiryMax: BigInt(offer.expiry),
    deadline: BigInt(Math.floor(Date.now() / 1000) + 2 * 3600),
  };

  const [user] = await ethers.getSigners();
  const gw = await ethers.getContractAt("SideriqIntentGateway", evm.intent_gateway);
  const fee = await gw.quoteSubmit(order, user.address, "0x");
  const orderId = await gw.nextOrderId(user.address);
  console.log("quote", ethers.formatEther(fee.nativeFee), "ETH; orderId", orderId);
  const tx = await gw.submitIntent(order, "0x", { value: fee.nativeFee });
  const rc = await tx.wait();
  console.log("submitIntent", tx.hash, "block", rc?.blockNumber);
  console.log(`LayerZero Scan: https://testnet.layerzeroscan.com/tx/${tx.hash}`);

  const out = join(ROOT, "deployments", "crosschain-evidence.json");
  const list = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : [];
  list.push({ at: new Date().toISOString(), kind: "evm_submit_intent", tx: tx.hash, order_id: orderId, stellar_owner: owner, offer_id: offerId, lz_fee_wei: fee.nativeFee.toString() });
  writeFileSync(out, JSON.stringify(list, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
