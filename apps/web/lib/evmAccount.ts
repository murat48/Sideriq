"use client";
/**
 * The Stellar account of a MetaMask user: a SIDERIQ EVM account
 * (contracts/stellar/contracts/evm_account) owned by their Ethereum address
 * and deployed by the factory at a deterministic address, so the same
 * MetaMask account finds the same Stellar account on any device.
 *
 * Only the Ethereum key can authorise the account (EIP-712 in MetaMask).
 * Stellar transactions still need a fee-paying source account: this module
 * keeps a throwaway "fee key" in localStorage, funded with free testnet XLM
 * by friendbot. The fee key has no authority over the EVM account and holds
 * nothing else; losing it loses nothing (a new one is made). TESTNET only:
 * on mainnet fees would come from a sponsor/relayer instead.
 */
import { Address, Keypair, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { evmOwnerBytes } from "@sideriq/sdk";
import { D, PASSPHRASE } from "./config";
import { addr, i128, invoke, read, server, struct, sym, type Signer } from "./stellar";

const FEE_KEY = "sideriq.testnet.evmFeeKey.v1";

export const EVM_ACCOUNTS_ENABLED = !!D.evm_account_factory;

const ownerArg = (evmAddress: string) => xdr.ScVal.scvBytes(Buffer.from(evmOwnerBytes(evmAddress)));

/** The C-address the factory gives this Ethereum address (deployed or not). */
export const evmAccountAddress = (evmAddress: string) => read<string>(D.evm_account_factory, "address_of", [ownerArg(evmAddress)]);
export const evmAccountDeployed = (evmAddress: string) => read<boolean>(D.evm_account_factory, "is_deployed", [ownerArg(evmAddress)]);

function feeKeypair(): Keypair {
  const s = localStorage.getItem(FEE_KEY);
  if (s) {
    try {
      return Keypair.fromSecret(s);
    } catch {
      /* fall through: replace a corrupt entry */
    }
  }
  const kp = Keypair.random();
  localStorage.setItem(FEE_KEY, kp.secret());
  return kp;
}

/** A funded fee-payer for this browser (friendbot on first use) and a signer for its envelopes. */
export async function feePayer(): Promise<{ source: string; sign: Signer; local: true }> {
  const kp = feeKeypair();
  try {
    await server.getAccount(kp.publicKey());
  } catch {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!r.ok) throw new Error("Could not get free testnet XLM for fees (friendbot). Try again in a minute.");
  }
  const sign: Signer = async (txXdr) => {
    const tx = TransactionBuilder.fromXDR(txXdr, PASSPHRASE);
    tx.sign(kp);
    return tx.toXDR();
  };
  return { source: kp.publicKey(), sign, local: true };
}

/** Deploys the account (permissionless; no MetaMask prompt) and returns its address. */
export async function createEvmAccount(evmAddress: string, onStatus?: (s: string) => void): Promise<string> {
  onStatus?.("Preparing a fee payer (free testnet XLM)…");
  const fee = await feePayer();
  const r = await invoke({ ...fee, contract: D.evm_account_factory, method: "deploy", args: [ownerArg(evmAddress)], onStatus });
  return String(r.value);
}

/** The account's own spending policy for one token: per-transaction and per-day caps, and what is already spent today. */
export async function evmSpendLimit(account: string, token: string): Promise<{ perTx: bigint; perDay: bigint; spentToday: bigint } | null> {
  const p = await read<{ spend?: Map<string, { per_tx: bigint; per_day: bigint }> | Record<string, { per_tx: bigint; per_day: bigint }> }>(account, "policy");
  const spend = p?.spend;
  const lim = spend instanceof Map ? spend.get(token) : spend?.[token];
  if (!lim) return null;
  const spentToday = await read<bigint>(account, "spent_today", [new Address(token).toScVal()]);
  return { perTx: BigInt(lim.per_tx), perDay: BigInt(lim.per_day), spentToday: BigInt(spentToday ?? 0) };
}

/** Addresses this account may send tokens to (its policy's recipient allow-list). */
export async function evmRecipients(account: string): Promise<string[]> {
  const p = await read<{ recipients?: string[] }>(account, "policy");
  return (p?.recipients ?? []).map(String);
}

/**
 * The account's current policy with `dest` added to the recipient allow-list (and, if given,
 * a spend limit for a token it does not list yet, calls it may make on `dest`, and a second contract with its calls), as the ScVal `set_policy` takes.
 * Existing calls and spend limits are copied exactly as they are on chain.
 * Soroban maps must be sorted by key; every key here is a contract address, which sorts by its 32-byte id.
 */
/**
 * Spend limits the web app adds for a token the account's policy does not list yet
 * (products listed after the factory's default policy). The owner signs this in MetaMask.
 */
export const DEFAULT_WITHDRAW_LIMITS: Record<string, { perTx: bigint; perDay: bigint }> = {
  TGOLD: { perTx: 10_000_000n, perDay: 2n * 10_000_000n },
  TGOLDSIM: { perTx: 10_000_000n, perDay: 2n * 10_000_000n },
  TSILVER: { perTx: 50n * 10_000_000n, perDay: 100n * 10_000_000n },
  TEUR: { perTx: 2_000n * 10_000_000n, perDay: 5_000n * 10_000_000n },
  TBOND: { perTx: 2_000n * 10_000_000n, perDay: 5_000n * 10_000_000n },
};

export async function policyWithRecipient(
  account: string,
  dest: string,
  addLimit?: { token: string; perTx: bigint; perDay: bigint },
  addCalls?: string[],
  also?: { contract: string; calls: string[] },
): Promise<xdr.ScVal> {
  type Native = { calls: Record<string, string[]>; spend: Record<string, { per_tx: bigint; per_day: bigint }>; recipients: string[] };
  const p = await read<Native>(account, "policy");
  const byId = (a: string, b: string) => Buffer.compare(StrKey.decodeContract(a), StrKey.decodeContract(b));
  const amap = <T,>(o: Record<string, T>, val: (v: T) => xdr.ScVal) =>
    xdr.ScVal.scvMap(
      Object.keys(o)
        .sort(byId)
        .map((k) => new xdr.ScMapEntry({ key: addr(k), val: val(o[k]) })),
    );
  const spend = { ...p.spend };
  if (addLimit && !spend[addLimit.token]) spend[addLimit.token] = { per_tx: addLimit.perTx, per_day: addLimit.perDay };
  const recipients = p.recipients.map(String);
  const calls = addCalls ? { ...p.calls, [dest]: [...new Set([...(p.calls[dest] ?? []).map(String), ...addCalls])].sort() } : { ...p.calls };
  if (!recipients.includes(dest)) recipients.push(dest);
  if (also) {
    calls[also.contract] = [...new Set([...(calls[also.contract] ?? []).map(String), ...also.calls])].sort();
    if (!recipients.includes(also.contract)) recipients.push(also.contract);
  }
  return struct({
    calls: amap(calls, (fns) => xdr.ScVal.scvVec(fns.map((f) => sym(String(f))))),
    spend: amap(spend, (l) => struct({ per_tx: i128(BigInt(l.per_tx)), per_day: i128(BigInt(l.per_day)) })),
    recipients: xdr.ScVal.scvVec(recipients.map(addr)),
  });
}

/** Whether the account's policy lets it call these functions of `contract` and pay it. */
export async function policyAllows(account: string, contract: string, fns: string[]): Promise<boolean> {
  const p = await read<{ calls: Record<string, string[]>; recipients: string[] }>(account, "policy");
  const has = (p.calls[contract] ?? []).map(String);
  return p.recipients.map(String).includes(contract) && fns.every((f) => has.includes(f));
}
