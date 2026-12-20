/** Shared helpers for SIDERIQ testnet scripts (Node >= 22, --experimental-strip-types). */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, rpc, xdr, nativeToScVal,
} from "@stellar/stellar-sdk";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const NET = process.env.STELLAR_NETWORK ?? "testnet";
export const RPC_URL = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);
export const S7 = 10_000_000n;

export type Deployments = Record<string, string>;
const DEP = join(ROOT, "deployments", `${NET}.json`);
export const deployments = (): Deployments => JSON.parse(readFileSync(DEP, "utf8"));
export function record(key: string, value: string) {
  const d = deployments();
  d[key] = value;
  writeFileSync(DEP, JSON.stringify(d, null, 2) + "\n");
}

const EVIDENCE = join(ROOT, "deployments", `${NET}-evidence.json`);
export function evidence(entry: Record<string, unknown>) {
  const list = existsSync(EVIDENCE) ? JSON.parse(readFileSync(EVIDENCE, "utf8")) : [];
  list.push({ at: new Date().toISOString(), ...entry });
  writeFileSync(EVIDENCE, JSON.stringify(list, null, 2) + "\n");
}

/** Secret for a Stellar CLI identity, read on demand and never printed. */
export function cliKeypair(name: string): Keypair {
  const secret = execFileSync("stellar", ["keys", "secret", name], { encoding: "utf8" }).trim();
  return Keypair.fromSecret(secret);
}
export const cliAddress = (name: string) => execFileSync("stellar", ["keys", "address", name], { encoding: "utf8" }).trim();

export function secretsDir() {
  const d = join(ROOT, ".secrets");
  if (!existsSync(d)) mkdirSync(d, { mode: 0o700 });
  return d;
}

// ----- ScVal helpers (contract types encode by name; struct maps are key-sorted)
export const sym = (s: string) => xdr.ScVal.scvSymbol(s);
export const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
export const u64 = (v: bigint | number) => nativeToScVal(BigInt(v), { type: "u64" });
export const addr = (a: string) => Address.fromString(a).toScVal();
export const enumVal = (variant: string, ...vals: xdr.ScVal[]) => xdr.ScVal.scvVec([sym(variant), ...vals]);
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })),
  );
}

export function invokeOp(contract: string, fn: string, args: xdr.ScVal[], auth: xdr.SorobanAuthorizationEntry[] = []) {
  return Operation.invokeContractFunction({ contract, function: fn, args, auth });
}

export async function buildTx(source: Keypair, op: xdr.Operation) {
  const acct = await server.getAccount(source.publicKey());
  return new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(120).build();
}

export async function sendAndWait(tx: ReturnType<TransactionBuilder["build"]>) {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 60; i++) {
    const r = await server.getTransaction(sent.hash);
    if (r.status === "SUCCESS") return { hash: sent.hash, result: r };
    if (r.status === "FAILED") throw new Error(`tx ${sent.hash} failed`);
    await new Promise((res) => setTimeout(res, 1500));
  }
  throw new Error(`tx ${sent.hash} not confirmed in time`);
}

export const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
