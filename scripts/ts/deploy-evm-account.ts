/**
 * TESTNET. Deploys the EVM-key Stellar account system (idempotent):
 *   1. uploads the sideriq-evm-account wasm,
 *   2. deploys sideriq-evm-account-factory with that wasm hash and the
 *      default trading policy (the same one the ML-DSA smart account gets),
 *   3. records evm_account_wasm_hash / evm_account_factory in
 *      deployments/testnet.json and an evidence entry.
 *
 * Build first:  cd contracts/stellar && stellar contract build \
 *   --package sideriq-evm-account && stellar contract build --package sideriq-evm-account-factory
 *
 *   node --experimental-strip-types scripts/ts/deploy-evm-account.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Address, Operation, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { ROOT, S7, addr, buildTx, cliKeypair, deployments, evidence, explorer, i128, record, sendAndWait, server, sym } from "./lib.ts";

const d = deployments();
const deployer = cliKeypair(process.env.DEPLOYER ?? "sideriq-deployer");
const WASM_DIR = join(ROOT, "contracts/stellar/target/wasm32v1-none/release");

async function run(op: xdr.Operation, label: string) {
  const tx = await buildTx(deployer, op);
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`${label}: ${(sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  const a = rpc.assembleTransaction(tx, sim).build();
  a.sign(deployer);
  const { hash, result } = await sendAndWait(a);
  console.log(`${label} -> ${explorer(hash)}`);
  return { hash, value: result.returnValue ? scValToNative(result.returnValue) : undefined };
}

/** Soroban maps must be sorted by key bytes; here every key is an address. */
function addrMap(entries: [string, xdr.ScVal][]): xdr.ScVal {
  const raw = (a: string) => Address.fromString(a).toBuffer().toString("hex");
  return xdr.ScVal.scvMap(entries.sort(([a], [b]) => (raw(a) < raw(b) ? -1 : 1)).map(([k, v]) => new xdr.ScMapEntry({ key: addr(k), val: v })));
}
const symVec = (...s: string[]) => xdr.ScVal.scvVec(s.map(sym));
const limit = (perTx: bigint, perDay: bigint) =>
  xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: sym("per_day"), val: i128(perDay) }), new xdr.ScMapEntry({ key: sym("per_tx"), val: i128(perTx) })]);

/** Same default as the ML-DSA smart account (apps/web/app/security/page.tsx). */
const policy = xdr.ScVal.scvMap([
  new xdr.ScMapEntry({
    key: sym("calls"),
    val: addrMap([
      [d.order_engine, symVec("cancel", "create_order", "protected_buy")],
      [d.options_market, symVec("cancel_offer", "claim_to", "create_offer", "fill_offer")],
    ]),
  }),
  new xdr.ScMapEntry({ key: sym("recipients"), val: xdr.ScVal.scvVec([addr(d.order_engine), addr(d.options_market)]) }),
  new xdr.ScMapEntry({
    key: sym("spend"),
    val: addrMap([
      [d.testusd, limit(2_000n * S7, 5_000n * S7)],
      [d.tgold, limit(1n * S7, 2n * S7)],
    ]),
  }),
]);

// 1. wasm ------------------------------------------------------------------------
const wasm = readFileSync(join(WASM_DIR, "sideriq_evm_account.wasm"));
const up = await run(Operation.uploadContractWasm({ wasm }), "upload sideriq-evm-account");
const wasmHash = Buffer.from(up.value as Uint8Array).toString("hex");
record("evm_account_wasm_hash", wasmHash);
console.log("wasm hash", wasmHash);

// 2. factory ---------------------------------------------------------------------
if (d.evm_account_factory && d.evm_account_wasm_hash === wasmHash) {
  console.log("factory already deployed for this wasm:", d.evm_account_factory);
} else {
  const fWasm = readFileSync(join(WASM_DIR, "sideriq_evm_account_factory.wasm"));
  const fUp = await run(Operation.uploadContractWasm({ wasm: fWasm }), "upload sideriq-evm-account-factory");
  const salt = Buffer.alloc(32);
  crypto.getRandomValues(salt);
  const dep = await run(
    Operation.createCustomContract({
      address: Address.fromString(deployer.publicKey()),
      wasmHash: Buffer.from(fUp.value as Uint8Array),
      salt,
      constructorArgs: [xdr.ScVal.scvBytes(Buffer.from(wasmHash, "hex")), policy],
    }),
    "deploy factory",
  );
  const factory = String(dep.value);
  record("evm_account_factory", factory);
  evidence({ kind: "evm_account_factory_deployed", factory, account_wasm_hash: wasmHash, tx: dep.hash, note: "EVM-key (EIP-712 / secp256k1) Stellar accounts, one per Ethereum address, no admin" });
  console.log("factory", factory);
}
