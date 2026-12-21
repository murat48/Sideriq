/**
 * Submit a Universal Protected Order from Arbitrum Sepolia WITH its escrow:
 * the user's TESTUSD (bridged from Stellar first, see scripts/ts/oft-bridge.ts)
 * travels through the LayerZero OFT to the Stellar gateway, carrying the order
 * as the compose message. On Stellar, `lz_compose` binds the credit to the
 * order and opens it in the OrderEngine.
 *
 *   STELLAR_OWNER=G...|C... OFFER_ID=3 SPEND=1000 LIMIT=3800 \
 *   EVM_DEPLOYER_KEY=... npx hardhat run scripts/submit-funded.ts --network arbitrumSepolia
 */
import { ethers } from "hardhat";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { execFileSync } from "child_process";
import { StrKey } from "@stellar/stellar-sdk";

const ROOT = join(__dirname, "..", "..", "..");
const S7 = 10_000_000n;
const up10 = (v: bigint) => ((v + 9n) / 10n) * 10n; // OFT shared decimals 6: multiples of 10 base units

async function main() {
  const stellar = JSON.parse(readFileSync(join(ROOT, "deployments", "testnet.json"), "utf8"));
  const evm = JSON.parse(readFileSync(join(ROOT, "deployments", "arbitrum-sepolia.json"), "utf8"));
  const owner = process.env.STELLAR_OWNER;
  if (!owner) throw new Error("set STELLAR_OWNER (Stellar G or C address that receives the outputs)");
  const offerId = process.env.OFFER_ID ?? "1";
  const spend = up10(BigInt(Math.round(Number(process.env.SPEND ?? "1000") * 1e7)));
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
    maxPremium: up10(premium + premium / 50n + 1n),
    expiryMin: BigInt(offer.expiry),
    expiryMax: BigInt(offer.expiry),
    deadline: BigInt(Math.floor(Date.now() / 1000) + 2 * 3600),
  };

  const [user] = await ethers.getSigners();
  const gw = await ethers.getContractAt("SideriqIntentGateway", evm.intent_gateway);
  const usd = await ethers.getContractAt("SideriqTestUSD", evm.testusd_oft);
  const escrow = await gw.escrowAmount(order);
  const bal = await usd.balanceOf(user.address);
  console.log(`escrow ${Number(escrow) / 1e7} TESTUSD; balance on Arbitrum ${Number(bal) / 1e7}`);
  if (bal < escrow) throw new Error("not enough TESTUSD on Arbitrum Sepolia: bridge some first (scripts/ts/oft-bridge.ts)");
  if ((await usd.allowance(user.address, evm.intent_gateway)) < escrow) {
    const a = await usd.approve(evm.intent_gateway, escrow);
    await a.wait();
    console.log("approve", a.hash);
  }
  const fee = await gw.quoteFundedSubmit(order, user.address, "0x");
  const orderId = await gw.nextOrderId(user.address);
  console.log("LayerZero fee", ethers.formatEther(fee.nativeFee), "ETH; orderId", orderId);
  const tx = await gw.submitFundedIntent(order, "0x", { value: fee.nativeFee });
  const rc = await tx.wait();
  console.log("submitFundedIntent", tx.hash, "block", rc?.blockNumber);
  console.log(`LayerZero Scan: https://testnet.layerzeroscan.com/tx/${tx.hash}`);

  const out = join(ROOT, "deployments", "crosschain-evidence.json");
  const list = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : [];
  list.push({ at: new Date().toISOString(), kind: "evm_submit_funded_intent", tx: tx.hash, order_id: orderId, stellar_owner: owner, offer_id: offerId, escrow_testusd: escrow.toString(), lz_fee_wei: fee.nativeFee.toString() });
  writeFileSync(out, JSON.stringify(list, null, 2) + "\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
