"use client";
/**
 * Thin, typed Soroban client for the browser. Reads use simulation (no
 * signature, no fee). Writes are signed by the connected wallet (Stellar Wallets Kit);
 * when an ML-DSA smart account is the acting party, its authorization entries
 * are additionally signed in-browser with ML-DSA-65 (the secret key never
 * leaves this tab).
 */
import { Buffer } from "buffer";
import {
  Account,
  Address,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { signSmartAccountEntries } from "@sideriq/sdk";
import { D, PASSPHRASE, RPC_URL } from "./config";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export const server = new rpc.Server(RPC_URL);
export const S7 = 10_000_000n;

// ----- ScVal builders ---------------------------------------------------------
export const sym = (s: string) => xdr.ScVal.scvSymbol(s);
export const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
export const u64 = (v: bigint | number) => nativeToScVal(BigInt(v), { type: "u64" });
export const u32 = (v: number) => nativeToScVal(v, { type: "u32" });
export const addr = (a: string) => Address.fromString(a).toScVal();
export const none = () => xdr.ScVal.scvVoid();
export const enumVal = (variant: string, ...vals: xdr.ScVal[]) => xdr.ScVal.scvVec([sym(variant), ...vals]);
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(Object.keys(fields).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })));
}

// ----- reads ------------------------------------------------------------------
const READ_SOURCE = D.deployer; // any existing account; simulation never signs

export async function read<T = unknown>(contract: string, method: string, args: xdr.ScVal[] = []): Promise<T> {
  const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract, function: method, args }))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(cleanError(sim.error, contract));
  const rv = sim.result?.retval;
  return (rv ? scValToNative(rv) : undefined) as T;
}

export async function tryRead<T>(contract: string, method: string, args: xdr.ScVal[] = []): Promise<T | null> {
  try {
    return await read<T>(contract, method, args);
  } catch {
    return null;
  }
}

export async function balance(token: string, who: string): Promise<bigint> {
  return BigInt((await tryRead<bigint>(token, "balance", [addr(who)])) ?? 0n);
}

// ----- writes -----------------------------------------------------------------
export type Signer = (txXdr: string) => Promise<string>;

export interface SmartSigner {
  account: string; // C-address of the ML-DSA smart account
  secretKey: Uint8Array;
}

export interface WriteResult {
  hash: string;
  value: unknown;
  cpuInsns?: string;
}

export async function invoke(opts: {
  source: string; // fee-paying G-address (connected wallet)
  sign: Signer;
  contract: string;
  method: string;
  args: xdr.ScVal[];
  smart?: SmartSigner;
  onStatus?: (s: string) => void;
}): Promise<WriteResult> {
  const op = (auth: xdr.SorobanAuthorizationEntry[] = []) =>
    Operation.invokeContractFunction({ contract: opts.contract, function: opts.method, args: opts.args, auth });
  return submit({ ...opts, op, contract: opts.contract });
}

export async function submit(opts: {
  source: string;
  sign: Signer;
  op: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation;
  smart?: SmartSigner;
  onStatus?: (s: string) => void;
  contract?: string;
}): Promise<WriteResult> {
  const status = opts.onStatus ?? (() => {});
  const build = async (auth?: xdr.SorobanAuthorizationEntry[]) => {
    const acct = await server.getAccount(opts.source);
    return new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(opts.op(auth))
      .setTimeout(180)
      .build();
  };
  status("Simulating…");
  let tx = await build();
  let sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(cleanError(sim.error, opts.contract));

  if (opts.smart) {
    status("Signing authorization with ML-DSA-65…");
    const latest = (await server.getLatestLedger()).sequence;
    const entries = sim.result?.auth ?? [];
    const signed = await signSmartAccountEntries(entries, opts.smart.account, opts.smart.secretKey, PASSPHRASE, latest + 60);
    tx = await build(signed);
    status("Re-simulating with ML-DSA signature…");
    sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(cleanError(sim.error, opts.contract));
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  status("Waiting for wallet signature…");
  const signedXdr = await opts.sign(prepared.toXDR());
  const signedTx = TransactionBuilder.fromXDR(signedXdr, PASSPHRASE);
  status("Submitting…");
  const sent = await server.sendTransaction(signedTx);
  if (sent.status === "ERROR") throw new Error("Submission rejected by the network (status ERROR). Check balances and try again.");
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const r = await server.getTransaction(sent.hash);
    if (r.status === "SUCCESS") {
      return {
        hash: sent.hash,
        value: r.returnValue ? scValToNative(r.returnValue) : undefined,
        cpuInsns: (sim as { cost?: { cpuInsns?: string } }).cost?.cpuInsns,
      };
    }
    if (r.status === "FAILED") throw new Error(`Transaction ${sent.hash} failed on-chain`);
  }
  throw new Error(`Timed out waiting for ${sent.hash}`);
}

// ----- errors -----------------------------------------------------------------
const names = (s: string) => Object.fromEntries(s.split(" ").map((n, i) => [i + 1, n]));
const CONTRACT_ERRORS: Record<string, Record<number, string>> = {
  [D.options_market]: names(
    "Paused NotFound OptionsDisabled NotRwa InvalidTerms ExpiryTooFar CollateralCap MathError NotWriter OfferNotOpen OfferExpired NotDesignatedBuyer QtyExceedsRemaining PremiumAboveMax NotExpired AlreadyFinal AwaitingPrice NothingToClaim Insolvent FeeTooHigh TransferMismatch",
  ),
  [D.order_engine]: names(
    "Paused NotFound NotOwner NotOpen DeadlinePassed DeadlineNotPassed InvalidTerms SpotDisabled AdapterNotAllowed LimitNotMet MinOutNotMet TriggerNotMet OfferMismatch PremiumAboveMax DeliveryMismatch NotRwa MathError NotGateway EscrowMismatch",
  ),
  [D.registry]: {
    ...names("NotFound CryptoOptionsForbidden BadOraclePolicy FeedMetadataMismatch TokenDecimalsMismatch BadRiskSettings SettlementDecimals NoPendingAdmin"),
    10: "InsufficientQuorum (oracle guard)", 11: "Disagreement (oracle deviation guard)", 12: "InvalidPrice", 13: "Overflow", 14: "Disabled",
  },
  smart: names("CallNotAllowed RecipientNotAllowed OverTxLimit OverDailyLimit UnsupportedContext MalformedArgs NoRecoveryKey RecoveryNotAllowed NoPending TooEarly BadDelay"),
};

/** Turn a host error string into something a user can act on. */
export function cleanError(e: string, contract?: string): string {
  const m = e.match(/Error\((Contract|Auth|Budget|Storage|Value|WasmVm|Crypto), #?(\w+)\)/);
  if (m) {
    const [, kind, code] = m;
    const n = Number(code);
    if (kind === "Contract") {
      const hint = (contract && CONTRACT_ERRORS[contract]?.[n]) || undefined;
      const sa = CONTRACT_ERRORS.smart[n];
      return hint ? `Contract error #${n}: ${hint}` : `Contract error #${n}${sa && /check_auth/.test(e) ? ` (smart-account policy: ${sa})` : ""}`;
    }
    if (kind === "Auth") return "Authorization rejected (signature or smart-account policy check failed)";
    return `${kind} error ${code}`;
  }
  return e.split("\n")[0].slice(0, 300);
}

export const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
export const unhex = (h: string) => new Uint8Array(Buffer.from(h.replace(/^0x/, ""), "hex"));
