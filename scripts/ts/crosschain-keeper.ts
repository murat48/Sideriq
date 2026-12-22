/**
 * One-shot Stellar-side keeper for a single cross-chain intent: waits for
 * LayerZero delivery, then funds (message-only), executes and ACKs it.
 * The always-on version is crosschain-watch.ts (`npm run keeper:watch`).
 *
 *   ADAPTER=soroswap_adapter|aquarius_adapter|test_amm \
 *   node --experimental-strip-types scripts/ts/crosschain-keeper.ts 0x<orderId> [offerId]
 */
import { cliKeypair, deployments } from "./lib.ts";
import { Keeper, crosschainEvidence } from "./keeper-core.ts";

const orderHex = (process.argv[2] ?? "").replace(/^0x/, "").toLowerCase();
if (!/^[0-9a-f]{64}$/.test(orderHex)) throw new Error("usage: crosschain-keeper.ts 0x<orderId 32 bytes> [offerId]");
const offerArg = process.argv[3] ? BigInt(process.argv[3]) : undefined;
const k = new Keeper(cliKeypair(process.env.KEEPER ?? "sideriq-keeper"));

console.log("waiting for LayerZero delivery to", deployments().gateway);
let intent: Record<string, unknown> | undefined;
for (let i = 0; i < 240 && !(intent = await k.intent(orderHex)); i++) await new Promise((r) => setTimeout(r, 15_000));
if (!intent) throw new Error("intent not delivered within 60 minutes");
const guid = "0x" + Buffer.from(intent.guid as Uint8Array).toString("hex");
console.log("delivered: guid", guid, "status", intent.status);
crosschainEvidence(orderHex, { kind: "stellar_intent_delivered", guid, owner: intent.owner, escrow: String(intent.escrow_amount) });

const acked = new Set<string>();
for (let i = 0; i < 120; i++) {
  if (await k.advance(orderHex, acked, offerArg)) break;
  await new Promise((r) => setTimeout(r, 15_000));
}
console.log(acked.size ? "ACK sent. Track it on https://testnet.layerzeroscan.com and in the EVM gateway's intents(orderId)." : "nothing left to do");
