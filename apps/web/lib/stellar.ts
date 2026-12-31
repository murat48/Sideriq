"use client";
/**
 * Thin, typed Soroban client for the browser. Reads use simulation (no
 * signature, no fee). Writes are signed by the connected wallet (Stellar Wallets Kit);
 * when an ML-DSA smart account is the acting party, its authorization entries
 * are additionally signed in-browser with ML-DSA-65 (the secret key never
 * leaves this tab). When an EVM account acts, its entries are signed with
 * EIP-712 in MetaMask and a local fee key (testnet XLM only, no authority)
 * pays and signs the envelope.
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
  StrKey,
  xdr,
} from "@stellar/stellar-sdk";
import { signEvmAccountEntries, signSmartAccountEntries, type TypedDataSigner } from "@sideriq/sdk";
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
export const bool = (v: boolean) => xdr.ScVal.scvBool(v);
export const none = () => xdr.ScVal.scvVoid();
export const enumVal = (variant: string, ...vals: xdr.ScVal[]) => xdr.ScVal.scvVec([sym(variant), ...vals]);
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(Object.keys(fields).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })));
}

// ----- reads ------------------------------------------------------------------
const READ_SOURCE = D.deployer; // any existing account; simulation never signs

/** The public RPC refuses bursts ("preflight queue full"), as a result or as a thrown { code, message }: ask again a little later. */
async function simulate(tx: Parameters<typeof server.simulateTransaction>[0]) {
  for (let i = 1; ; i++) {
    const last = i === 4;
    try {
      const sim = await server.simulateTransaction(tx);
      if (last || !rpc.Api.isSimulationError(sim) || !/queue full/i.test(sim.error)) return sim;
    } catch (e) {
      if (last || !/queue full|retry later/i.test(String((e as { message?: unknown } | null)?.message ?? e))) throw e;
    }
    await new Promise((r) => setTimeout(r, 800 * i));
  }
}

export async function read<T = unknown>(contract: string, method: string, args: xdr.ScVal[] = []): Promise<T> {
  const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract, function: method, args }))
    .setTimeout(30)
    .build();
  const sim = await simulate(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(cleanError(sim.error, contract, undefined, sim.events));
  const rv = sim.result?.retval;
  return (rv ? scValToNative(rv) : undefined) as T;
}

/**
 * Stored records read straight from the ledger, up to 200 per request, instead of one simulation each.
 * A record the RPC does not return (missing or archived) comes back as null.
 */
export async function readStored<T>(contract: string, keys: xdr.ScVal[]): Promise<(T | null)[]> {
  const wanted = keys.map((key) =>
    xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: Address.fromString(contract).toScAddress(), key, durability: xdr.ContractDataDurability.persistent })),
  );
  const chunks = Array.from({ length: Math.ceil(wanted.length / 200) }, (_, i) => wanted.slice(i * 200, i * 200 + 200));
  const found = new Map<string, T>();
  for (const r of await Promise.all(chunks.map((x) => server.getLedgerEntries(...x))))
    for (const e of r.entries) if (e.val.type === "contractData") found.set(e.key.toXDR("base64"), scValToNative(e.val.contractData.val) as T);
  return wanted.map((k) => found.get(k.toXDR("base64")) ?? null);
}

/** Records 1..n kept under `Key::<variant>(u64)`; any the ledger read misses go through the contract's own getter. */
export async function readRecords<T>(contract: string, variant: string, n: number, getter: string): Promise<T[]> {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  const got = await readStored<T>(contract, ids.map((id) => enumVal(variant, u64(id))));
  return Promise.all(got.map((v, i) => v ?? read<T>(contract, getter, [u64(ids[i])])));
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

/** A SIDERIQ EVM account (C-address) whose authorizations are EIP-712 signatures from an Ethereum wallet. */
export interface EvmSigner {
  account: string;
  signTypedData: TypedDataSigner;
}

export interface WriteResult {
  hash: string;
  value: unknown;
  cpuInsns?: string;
}

export async function invoke(opts: {
  source: string; // fee-paying G-address (connected wallet)
  sign: Signer;
  local?: boolean; // the fee payer signs in this browser, without a wallet prompt
  contract: string;
  method: string;
  args: xdr.ScVal[];
  smart?: SmartSigner;
  evm?: EvmSigner;
  onStatus?: (s: string) => void;
}): Promise<WriteResult> {
  const op = (auth: xdr.SorobanAuthorizationEntry[] = []) =>
    Operation.invokeContractFunction({ contract: opts.contract, function: opts.method, args: opts.args, auth });
  return submit({ ...opts, op, contract: opts.contract });
}

export async function submit(opts: {
  source: string;
  sign: Signer;
  local?: boolean;
  op: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation;
  smart?: SmartSigner;
  evm?: EvmSigner;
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
  let sim = await simulate(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(cleanError(sim.error, opts.contract, undefined, sim.events));

  if (opts.smart) {
    status("Signing authorization with ML-DSA-65…");
    const latest = (await server.getLatestLedger()).sequence;
    const entries = sim.result?.auth ?? [];
    const signed = await signSmartAccountEntries(entries, opts.smart.account, opts.smart.secretKey, PASSPHRASE, latest + 60);
    tx = await build(signed);
    status("Re-simulating with ML-DSA signature…");
    sim = await simulate(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(cleanError(sim.error, opts.contract, { kind: "smart", account: opts.smart.account }, sim.events));
  }

  if (opts.evm) {
    status("Confirm in your Ethereum wallet: authorize this action for your Stellar account…");
    const latest = (await server.getLatestLedger()).sequence;
    const entries = sim.result?.auth ?? [];
    const signed = await signEvmAccountEntries(entries, opts.evm.account, opts.evm.signTypedData, PASSPHRASE, latest + 60);
    tx = await build(signed);
    status("Re-simulating with your wallet's signature…");
    sim = await simulate(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(cleanError(sim.error, opts.contract, { kind: "evm", account: opts.evm.account }, sim.events));
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  status(opts.evm || opts.local ? "Submitting…" : "Waiting for wallet signature…");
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
    if (r.status === "FAILED") throw new Error(`The network did not carry out this transaction, and nothing was taken except the small network fee. Something may have changed at the same moment, such as the price or another order. Please try again. (Transaction ${sent.hash})`);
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
  [D.auto_buy]: names(
    "Paused NotFound NotActive TooEarly InvalidTerms NotRwa Disabled AdapterNotAllowed PriceTooHigh PremiumTooHigh OfferMismatch BadSplit DeliveryMismatch MathError Insolvent FeeTooHigh NoFees",
  ),
  [D.auto_switch]: names(
    "Paused NotFound NotOpen InvalidTerms NotRwa Disabled AdapterNotAllowed TriggerNotMet DeadlinePassed DeadlineNotPassed PriceTooFar DeliveryMismatch MathError Insolvent FeeTooHigh NoFees",
  ),
  [D.gain_share]: {
    ...names("NotFound NotRwa OptionsDisabled InvalidTerms ExpiryTooFar CollateralCap MathError NotOwner NotOpen OfferExpired SelfDeal NotExpired AlreadyFinal AwaitingPrice NothingToClaim Insolvent TransferMismatch"),
    18: "LockAboveMax (the price moved; try again)", 19: "NoPrice (no live price right now)",
  },
  [D.registry]: {
    ...names("NotFound CryptoOptionsForbidden BadOraclePolicy FeedMetadataMismatch TokenDecimalsMismatch BadRiskSettings SettlementDecimals NoPendingAdmin"),
    10: "InsufficientQuorum (oracle guard)", 11: "Disagreement (oracle deviation guard)", 12: "InvalidPrice", 13: "Overflow", 14: "Disabled",
  },
  smart: names("CallNotAllowed RecipientNotAllowed OverTxLimit OverDailyLimit UnsupportedContext MalformedArgs NoRecoveryKey RecoveryNotAllowed NoPending TooEarly BadDelay"),
  evm: names("CallNotAllowed RecipientNotAllowed OverTxLimit OverDailyLimit UnsupportedContext MalformedArgs BadSignature WrongSigner"),
};
for (const k of ["auto_buy", "auto_switch"]) for (const v of ["v1", "v2", "v3"]) if (D[`${k}_${v}`]) CONTRACT_ERRORS[D[`${k}_${v}`]] = CONTRACT_ERRORS[D[k]];
for (const k of ["aquarius_adapter", "soroswap_adapter"])
  if (D[k]) CONTRACT_ERRORS[D[k]] = { ...names("BadAmount BadToken Slippage DeliveryMismatch NoPool"), 3: "Slippage (the price moved; try again)" };
if (D.soroswap_router) CONTRACT_ERRORS[D.soroswap_router] = { 507: "Slippage (the price moved; try again)" };
// Stellar Asset Contract (TESTUSD, TGOLD) errors.
const SAC_ERRORS = {
  ...names("InternalError OperationNotSupported AlreadyInitialized Unauthorized Authentication AccountMissing AccountIsNotClassic NegativeAmount Allowance"),
  10: "insufficient balance",
  11: "balance deauthorized",
  12: "overflow",
  13: "missing trustline (add the asset to the account first)",
};
for (const k of ["testusd", "tgold", "tsilver", "teur", "tbond", "tgoldsim"]) if (D[k]) CONTRACT_ERRORS[D[k]] = SAC_ERRORS;
if (D.test_amm) CONTRACT_ERRORS[D.test_amm] = { ...names("BadToken BadAmount Slippage NoLiquidity Overflow"), 3: "Slippage (the price moved; try again)" };

/** The contract that first raised the error, from the simulation's diagnostic events (oldest first). */
type SimEvents = { event: { contractId?: unknown; body?: { v0?: { topics?: { symbol?: string }[] } } } }[];
function errorOrigin(events?: unknown): string | undefined {
  for (const ev of (events as SimEvents | undefined) ?? []) {
    const e = ev?.event;
    if (e?.body?.v0?.topics?.[0]?.symbol !== "error" || !e.contractId) continue;
    const id = e.contractId;
    if (typeof id === "string") return id;
    if (id instanceof Uint8Array) return StrKey.encodeContract(Buffer.from(id));
    // the SDK's ContractId object
    if (typeof (id as { toXDR?: unknown }).toXDR === "function") return StrKey.encodeContract(Buffer.from((id as { toXDR(): Uint8Array }).toXDR()));
  }
  return undefined;
}

/** What an account-policy error means for the user. */
const POLICY_TEXT: Record<string, string> = {
  CallNotAllowed: "this account's policy does not allow this action",
  RecipientNotAllowed: "this account's policy does not allow paying that recipient",
  OverTxLimit: "over this account's per-transaction spending limit",
  OverDailyLimit: "over this account's daily spending limit",
  BadSignature: "the signature could not be verified",
  WrongSigner: "signed by a different key than this account's owner",
};

/** Turn a host error string into something a user can act on. */
export function cleanError(e: string, contract?: string, auth?: { kind: "evm" | "smart"; account: string }, events?: unknown): string {
  const m = e.match(/Error\((Contract|Auth|Budget|Storage|Value|WasmVm|Crypto), #?(\w+)\)/);
  if (m) {
    const [, kind, code] = m;
    const n = Number(code);
    // An error raised by the acting account's own __check_auth: a policy or signature failure, not the called contract.
    const origin = errorOrigin(events);
    const acct = auth && kind === "Contract" && (origin === auth.account || (!origin && /check_auth/.test(e))) ? CONTRACT_ERRORS[auth.kind][n] : undefined;
    if (acct) return `Blocked by your account (${acct}): ${POLICY_TEXT[acct] ?? "policy check failed"}.`;
    if (kind === "Contract") {
      const hint = (origin ? CONTRACT_ERRORS[origin]?.[n] : contract && CONTRACT_ERRORS[contract]?.[n]) || undefined;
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
