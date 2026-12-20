/**
 * On-chain ML-DSA proof on Stellar testnet.
 *
 *  1. Generate (or load) an ML-DSA-65 key. WARNING: the demo secret key is
 *     stored unencrypted in .secrets/ (gitignored). Testnet only.
 *  2. Deploy a SIDERIQ smart account whose only signer is that key, with a
 *     policy allowing the OrderEngine and TESTUSD transfers to the engine.
 *  3. Fund it with TESTUSD and submit a Universal Protected Order whose
 *     owner is the smart account: the account's Soroban auth entries are
 *     signed with ML-DSA-65 and verified on-chain by `verify_sig_ml_dsa_65`.
 *  4. Show three rejections from the real network: tampered signature,
 *     wrong key, and a validly signed but policy-violating transfer.
 *
 * Usage: node --experimental-strip-types scripts/ts/mldsa-demo.ts [offer_id]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { authorizeEntry, inspectAuthEntry, rpc, xdr } from "@stellar/stellar-sdk";
import { generateKeyPair, keyPairFromSeed, signSmartAccountEntries, authSigScVal, signPayload } from "../../packages/sdk/src/mldsa.ts";
import {
  PASSPHRASE, S7, addr, buildTx, cliAddress, cliKeypair, deployments, enumVal, evidence, explorer, i128,
  invokeOp, record, secretsDir, sendAndWait, server, struct, sym, u64, ROOT,
} from "./lib.ts";

const d = deployments();
const offerId = BigInt(process.argv[2] ?? process.env.OFFER_ID ?? "1");
const keeper = cliKeypair("sideriq-keeper"); // fee payer only: it cannot authorise the smart account

// 1. key ---------------------------------------------------------------------
const keyFile = join(secretsDir(), "mldsa-demo-owner.json");
let kp;
if (existsSync(keyFile)) {
  const j = JSON.parse(readFileSync(keyFile, "utf8"));
  kp = { publicKey: Uint8Array.from(Buffer.from(j.publicKey, "hex")), secretKey: Uint8Array.from(Buffer.from(j.secretKey, "hex")) };
  console.log("Loaded existing ML-DSA-65 demo key from .secrets/");
} else {
  console.warn("Generating a NEW ML-DSA-65 key. The secret key is written unencrypted to .secrets/ (testnet demo only). Back it up or lose the account.");
  kp = generateKeyPair();
  writeFileSync(keyFile, JSON.stringify({ publicKey: Buffer.from(kp.publicKey).toString("hex"), secretKey: Buffer.from(kp.secretKey).toString("hex") }), { mode: 0o600 });
}

// 2. smart account -------------------------------------------------------------
let acct = d.smart_account_demo;
if (!acct) {
  const policy = JSON.stringify({
    calls: { [d.order_engine]: ["protected_buy", "create_order", "cancel"] },
    spend: { [d.testusd]: { per_tx: (2000n * S7).toString(), per_day: (5000n * S7).toString() } },
    recipients: [d.order_engine],
  });
  const out = execFileSync("stellar", [
    "contract", "deploy", "--network", "testnet", "--source", "sideriq-deployer",
    "--wasm", join(ROOT, "contracts/stellar/target/wasm32v1-none/release/sideriq_smart_account.wasm"),
    "--", "--signer", Buffer.from(kp.publicKey).toString("hex"), "--policy", policy,
  ], { encoding: "utf8" });
  acct = out.trim().split("\n").pop()!.trim();
  record("smart_account_demo", acct);
  console.log("Deployed smart account", acct);
  execFileSync("stellar", [
    "contract", "invoke", "--network", "testnet", "--source", "sideriq-user", "--id", d.testusd, "--",
    "transfer", "--from", cliAddress("sideriq-user"), "--to", acct, "--amount", (3000n * S7).toString(),
  ], { stdio: "ignore" });
  console.log("Funded smart account with 3,000 TESTUSD");
}

// 3. ML-DSA-authorised protected order ------------------------------------------
const offer = execFileSync("stellar", ["contract", "invoke", "--network", "testnet", "--source", "sideriq-keeper", "--id", d.options_market, "--send=no", "--", "offer", "--offer_id", offerId.toString()], { encoding: "utf8" });
const o = JSON.parse(offer);
const [kh, kl] = o.payoff.PutSpread as [string, string];
const premium = (BigInt(o.premium_per_unit) * (S7 / 4n)) / S7;
const now = BigInt(Math.floor(Date.now() / 1000));
const terms = struct({
  spot_amount_in: i128(1000n * S7),
  min_qty_out: i128(S7 / 4n),
  limit_price: i128(4000n * S7),
  payoff: enumVal("PutSpread", i128(BigInt(kh)), i128(BigInt(kl))),
  protect_qty: i128(S7 / 4n),
  max_premium: i128(premium + S7),
  expiry_min: u64(BigInt(o.expiry) - 60n),
  expiry_max: u64(BigInt(o.expiry) + 60n),
});
const args = [addr(acct), sym("TGOLD"), terms, addr(d.test_amm), u64(offerId), u64(now + 600n)];

async function simulateWith(auth: xdr.SorobanAuthorizationEntry[]) {
  const tx = await buildTx(keeper, invokeOp(d.order_engine, "protected_buy", args, auth));
  return { tx, sim: await server.simulateTransaction(tx) };
}

const first = await simulateWith([]);
if (!rpc.Api.isSimulationSuccess(first.sim)) throw new Error("recording simulation failed: " + (first.sim as rpc.Api.SimulateTransactionErrorResponse).error);
const latest = (await server.getLatestLedger()).sequence;
const unsigned = first.sim.result!.auth;
const signed = await signSmartAccountEntries(unsigned, acct, kp.secretKey, PASSPHRASE, latest + 100);

// negative 1: tampered ML-DSA signature
const tampered = await Promise.all(unsigned.map((e) => {
  if (inspectAuthEntry(e).address !== acct) return e;
  return authorizeEntry(e, async (_pre, payload) => {
    const sig = signPayload(kp.secretKey, payload, acct);
    sig[100] ^= 0x01; // flip one bit
    return { signatureScVal: authSigScVal("Owner", sig) };
  }, latest + 100, PASSPHRASE);
}));
const t1 = await simulateWith(tampered);
console.log("tampered signature  ->", rpc.Api.isSimulationError(t1.sim) ? "REJECTED by network" : "UNEXPECTEDLY ACCEPTED");

// negative 2: a different ML-DSA key signs
const mallory = keyPairFromSeed(new Uint8Array(32).fill(66));
const wrongKey = await signSmartAccountEntries(unsigned, acct, mallory.secretKey, PASSPHRASE, latest + 100);
const t2 = await simulateWith(wrongKey);
console.log("wrong ML-DSA key    ->", rpc.Api.isSimulationError(t2.sim) ? "REJECTED by network" : "UNEXPECTEDLY ACCEPTED");

// positive: correct signature, then submit
const good = await simulateWith(signed);
if (!rpc.Api.isSimulationSuccess(good.sim)) { const ev = (good.sim as any).events ?? []; for (const e of ev) { try { console.error(JSON.stringify(e.toXdrObject ? e.toXdrObject() : e, (k, v) => typeof v === "bigint" ? v.toString() : (v instanceof Uint8Array ? (v.length > 64 ? `<${v.length}B>` : Buffer.from(v).toString("hex")) : v)).slice(0, 700)); } catch (x) { console.error(String(e).slice(0, 300)); } } throw new Error("signed simulation failed: " + (good.sim as rpc.Api.SimulateTransactionErrorResponse).error); }
const cost = good.sim.cost;
const assembled = rpc.assembleTransaction(good.tx, good.sim).build();
assembled.sign(keeper);
const { hash } = await sendAndWait(assembled);
console.log("ML-DSA-authorised protected_buy ->", explorer(hash));
evidence({ kind: "mldsa_protected_buy", tx: hash, smart_account: acct, offer_id: offerId.toString(), cpu_insns: cost?.cpuInsns, mem_bytes: cost?.memBytes, rejected_tampered: rpc.Api.isSimulationError(t1.sim), rejected_wrong_key: rpc.Api.isSimulationError(t2.sim) });

// negative 3: valid signature but the policy forbids the recipient
const stranger = cliAddress("sideriq-writer");
const xferArgs = [addr(acct), addr(stranger), i128(10n * S7)];
const x0 = await server.simulateTransaction(await buildTx(keeper, invokeOp(d.testusd, "transfer", xferArgs)));
if (rpc.Api.isSimulationSuccess(x0)) {
  const l2 = (await server.getLatestLedger()).sequence;
  const xs = await signSmartAccountEntries(x0.result!.auth, acct, kp.secretKey, PASSPHRASE, l2 + 100);
  const x1 = await server.simulateTransaction(await buildTx(keeper, invokeOp(d.testusd, "transfer", xferArgs, xs)));
  const rejected = rpc.Api.isSimulationError(x1);
  console.log("policy: transfer to non-allowlisted recipient (valid ML-DSA sig) ->", rejected ? "REJECTED by network" : "UNEXPECTEDLY ACCEPTED");
  evidence({ kind: "mldsa_policy_rejection", rejected, detail: rejected ? String((x1 as rpc.Api.SimulateTransactionErrorResponse).error).slice(0, 300) : "" });
}
