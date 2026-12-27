"use client";
/**
 * The ML-DSA-65 account: creating it, and keeping its key safe.
 *
 * The key is made in this browser and never sent anywhere. That also means nobody can
 * bring it back, so the app asks the user to save a key file before the account is used,
 * and can restore the account from that file. TESTNET only: on mainnet the key belongs in
 * a hardware or OS keystore, not in a file.
 */
import { Address, Operation, xdr } from "@stellar/stellar-sdk";
import { PK_LEN, generateKeyPair, signPayload, verifyPayload } from "@sideriq/sdk";
import { D, SMART_ACCOUNT_WASM_HASH } from "./config";
import { feePayer } from "./evmAccount";
import { addr, hex, i128, read, struct, submit, sym, unhex, type Signer } from "./stellar";
import type { StoredSmart } from "./wallet";

const S7 = 10_000_000n;
const FILE_FORMAT = "sideriq-ml-dsa-65-key/v1";

/** Soroban maps must be sorted by key; all keys here are contract addresses. */
function addrMap(entries: [string, xdr.ScVal][]): xdr.ScVal {
  const raw = (a: string) => hex(Address.fromString(a).toBuffer());
  return xdr.ScVal.scvMap(
    entries
      .filter(([a]) => !!a)
      .sort(([a], [b]) => (raw(a) < raw(b) ? -1 : 1))
      .map(([k, v]) => new xdr.ScMapEntry({ key: addr(k), val: v })),
  );
}
const symVec = (...s: string[]) => xdr.ScVal.scvVec(s.map(sym));
const limit = (perTx: bigint, perDay: bigint) => struct({ per_tx: i128(perTx * S7), per_day: i128(perDay * S7) });

/** Default trading policy: only the order engine, the options market, auto-buy plans, switch orders and shared gains, with spending limits. */
function defaultPolicy(): xdr.ScVal {
  return struct({
    calls: addrMap([
      [D.auto_buy, symVec("create", "stop")],
      [D.auto_switch, symVec("cancel", "create")],
      [D.order_engine, symVec("cancel", "create_order", "protected_buy")],
      [D.gain_share, symVec("accept", "cancel", "claim_to", "create")],
      [D.options_market, symVec("cancel_offer", "claim_to", "create_offer", "fill_offer")],
    ]),
    recipients: xdr.ScVal.scvVec([D.order_engine, D.options_market, D.auto_buy, D.auto_switch, D.gain_share].filter(Boolean).map(addr)),
    spend: addrMap([
      [D.testusd, limit(2_000n, 5_000n)],
      [D.tgold, limit(1n, 2n)],
      [D.tsilver, limit(50n, 100n)],
      [D.teur, limit(2_000n, 5_000n)],
      [D.tbond, limit(2_000n, 5_000n)],
    ]),
  });
}

/** Makes a key pair here and deploys the account. The payer covers the fee and gets no control over it. */
export async function createSmartAccount(payer: { source: string; sign: Signer } | null, onStatus: (s: string) => void) {
  if (!payer) onStatus("Preparing a fee payer (free testnet XLM)…");
  const fee = payer ?? (await feePayer());
  const kp = generateKeyPair();
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const r = await submit({
    ...fee,
    onStatus,
    op: () =>
      Operation.createCustomContract({
        address: Address.fromString(fee.source),
        wasmHash: Buffer.from(unhex(SMART_ACCOUNT_WASM_HASH)),
        salt: Buffer.from(salt),
        constructorArgs: [xdr.ScVal.scvBytes(Buffer.from(kp.publicKey)), defaultPolicy()],
      }),
  });
  const stored: StoredSmart = { account: String(r.value), publicKey: hex(kp.publicKey), secretKey: hex(kp.secretKey), backedUp: false };
  return { hash: r.hash, stored };
}

/** Saves the key file through the browser's download. */
export function downloadKeyFile(s: { account: string; publicKey: Uint8Array; secretKey: Uint8Array }) {
  const body = {
    format: FILE_FORMAT,
    network: "stellar-testnet",
    warning: "Anyone who has this file controls the account. Keep it private. Nobody can replace it if you lose it.",
    account: s.account,
    publicKey: hex(s.publicKey),
    secretKey: hex(s.secretKey),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `sideriq-key-${s.account.slice(0, 6)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Reads a key file and checks that its key really controls the account on chain. */
export async function readKeyFile(text: string): Promise<StoredSmart> {
  let f: Partial<Record<string, string>>;
  try {
    f = JSON.parse(text);
  } catch {
    throw new Error("This is not a SIDERIQ key file.");
  }
  const isHex = (s?: string) => !!s && s.length % 2 === 0 && /^[0-9a-f]+$/i.test(s);
  if (f?.format !== FILE_FORMAT || !f.account || !isHex(f.publicKey) || !isHex(f.secretKey)) throw new Error("This is not a SIDERIQ key file.");
  const pk = unhex(f.publicKey!);
  const sk = unhex(f.secretKey!);
  let ok = false;
  try {
    const probe = crypto.getRandomValues(new Uint8Array(32));
    ok = pk.length === PK_LEN && verifyPayload(pk, probe, f.account, signPayload(sk, probe, f.account));
  } catch {
    /* damaged key */
  }
  if (!ok) throw new Error("The key in this file is damaged.");
  let signer: Uint8Array;
  try {
    signer = await read<Uint8Array>(f.account, "signer");
  } catch {
    throw new Error("Could not read this account on Stellar testnet. Check your connection and try again.");
  }
  if (hex(signer) !== hex(pk)) throw new Error("This key no longer controls the account: its key was changed.");
  return { account: f.account, publicKey: hex(pk), secretKey: hex(sk), backedUp: true };
}
