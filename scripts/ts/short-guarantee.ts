/**
 * Demo helper (TESTNET): opens one real guaranteed-price position with a chosen date,
 * so that a settlement and its payment can be shown without waiting a month.
 *
 * The demo writer locks the full collateral and the buyer's identity pays the premium, as
 * for any other offer; the position belongs to --for. A strike above today's price
 * (--strike-pct over 100) makes a payment likely: say so when you show it, the
 * premium already includes the difference. Settlement reads the real reference price.
 *
 *   npm run short -- [--minutes 6 | --expiry 2026-12-28T12:00:00Z] [--strike-pct 102]
 *                    [--qty 0.2] [--product TGOLD] [--for <G… or C… address>] [--dry-run]
 */
import { type Keypair, StrKey, rpc, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { quotePremium } from "../../packages/sdk/src/pricing.ts";
import { NET, addr, buildTx, cliKeypair, deployments, enumVal, explorer, i128, invokeOp, sendAndWait, server, sym, u64 } from "./lib.ts";

if (NET !== "testnet") throw new Error("testnet only");
const opt = (n: string, dflt: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const d = deployments();
const writer = cliKeypair(process.env.WRITER ?? "sideriq-writer");
const payer = cliKeypair(process.env.BUYER ?? "sideriq-user");
const owner = opt("for", payer.publicKey());
const product = opt("product", "TGOLD");
const VOL: Record<string, number> = { TGOLD: 0.25, TSILVER: 0.5, TEUR: 0.08, TBOND: 0.02 };
const n = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const qty = BigInt(Math.round(Number(opt("qty", "0.2")) * 1e7));
const pct = Number(opt("strike-pct", "102"));
const now = Math.floor(Date.now() / 1000);
const expiry = process.argv.includes("--expiry") ? Math.floor(Date.parse(opt("expiry", "")) / 1000) : now + Math.round(Number(opt("minutes", "6")) * 60);

if (!StrKey.isValidContract(owner) && !StrKey.isValidEd25519PublicKey(owner)) throw new Error("--for must be a G… or C… address");
if (!(product in VOL) || qty <= 0n || !(pct > 50 && pct < 150)) throw new Error("bad --product, --qty or --strike-pct");
if (!(expiry >= now + 330)) throw new Error("the date must be at least 5.5 minutes away");
if ([0, 6].includes(new Date(expiry * 1000).getUTCDay())) throw new Error("no gold or FX prices on weekends: the position would be void");

async function call(kp: Keypair, contract: string, fn: string, args: xdr.ScVal[], send = false) {
  const tx = await buildTx(kp, invokeOp(contract, fn, args));
  const s = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  const value = s.result?.retval ? scValToNative(s.result.retval) : undefined;
  if (!send) return { value, hash: "" };
  const a = rpc.assembleTransaction(tx, s).build();
  a.sign(kp);
  return { value, hash: (await sendAndWait(a)).hash };
}

const spot = BigInt((await call(writer, d.registry, "spot_price", [sym(product)])).value.price);
const strike = (spot * BigInt(Math.round(pct * 100))) / 10_000n;
const premium = quotePremium({ spot, high: strike, low: 0n, secs: expiry - now, vol: VOL[product], marginBps: 1000 });
console.log(`${product} at ${n(spot)}; guaranteed ${n(strike)} for ${n(qty)}, on ${new Date(expiry * 1000).toISOString()}, premium ${n((premium * qty) / 10_000_000n)} TESTUSD, for ${owner}`);
if (process.argv.includes("--dry-run")) process.exit(0);

// reserved for this owner, so neither the quote bot nor other buyers touch it
const offer = await call(writer, d.options_market, "create_offer", [
  addr(writer.publicKey()), sym(product), enumVal("Put", i128(strike)), i128(qty), i128(premium), u64(expiry), u64(expiry), addr(owner),
], true);
console.log(`offer #${offer.value} -> ${explorer(offer.hash)}`);
const max = (premium * qty) / 10_000_000n + 1n;
const pos = await call(payer, d.options_market, "fill_offer", [addr(payer.publicKey()), addr(owner), u64(offer.value), i128(qty), i128(max)], true);
const after = Number((await call(payer, d.options_market, "settle_after", [u64(pos.value.id)])).value);
console.log(`position #${pos.value.id} -> ${explorer(pos.hash)}\ncan be settled from ${new Date(after * 1000).toISOString()}; the order bot (npm run demo) does it and pays`);
