/**
 * EVM-key signer for the SIDERIQ EVM account (contracts/stellar/contracts/evm_account):
 * a Stellar custom account owned by an Ethereum address and authorised with
 * EIP-712 signatures from an ordinary EVM wallet (MetaMask's
 * eth_signTypedData_v4).
 *
 * Typed data (must match the contract's `auth_digest`):
 *   domain  { name: "SIDERIQ Stellar Account", version: "1" }
 *   StellarAuthorization(string account, bytes32 payload)
 * where `account` is the account's C-address and `payload` the 32-byte Soroban
 * authorisation payload. The signature is passed as BytesN<65> (r || s || v).
 */
import { keccak_256 } from "@noble/hashes/sha3.js";
import { authorizeEntry, inspectAuthEntry, xdr } from "@stellar/stellar-sdk";

export const EVM_AUTH_DOMAIN = { name: "SIDERIQ Stellar Account", version: "1" } as const;
export const EVM_AUTH_TYPES = {
  StellarAuthorization: [
    { name: "account", type: "string" },
    { name: "payload", type: "bytes32" },
  ],
} as const;

const enc = new TextEncoder();
const hex = (b: Uint8Array) => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) out.set(x, (o += x.length) - x.length);
  return out;
};

/** The JSON MetaMask's eth_signTypedData_v4 expects for one authorisation. */
export function evmAuthTypedData(payload: Uint8Array, account: string): string {
  if (payload.length !== 32) throw new Error("payload must be 32 bytes");
  return JSON.stringify({
    domain: EVM_AUTH_DOMAIN,
    primaryType: "StellarAuthorization",
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
      ],
      ...EVM_AUTH_TYPES,
    },
    message: { account, payload: hex(payload) },
  });
}

/** EIP-712 digest of that message (what the contract recomputes in `__check_auth`). */
export function evmAuthDigest(payload: Uint8Array, account: string): Uint8Array {
  const k = (b: Uint8Array) => keccak_256(b);
  const domain = k(cat(k(enc.encode("EIP712Domain(string name,string version)")), k(enc.encode(EVM_AUTH_DOMAIN.name)), k(enc.encode(EVM_AUTH_DOMAIN.version))));
  const struct = k(cat(k(enc.encode("StellarAuthorization(string account,bytes32 payload)")), k(enc.encode(account)), payload));
  return k(cat(Uint8Array.of(0x19, 0x01), domain, struct));
}

/** Factory salt / owner argument: the 20-byte Ethereum address. */
export function evmOwnerBytes(address: string): Uint8Array {
  const h = address.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{40}$/.test(h)) throw new Error("not an Ethereum address");
  return Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));
}

/** Signs typed-data JSON and returns the 65-byte signature as 0x-hex (e.g. MetaMask eth_signTypedData_v4). */
export type TypedDataSigner = (typedDataJson: string) => Promise<string>;

/**
 * Sign every authorisation entry that belongs to `account` (an EVM account
 * C-address) through `signTypedData`; other entries are returned unchanged.
 * One wallet prompt per entry of this account.
 */
export async function signEvmAccountEntries(
  entries: xdr.SorobanAuthorizationEntry[],
  account: string,
  signTypedData: TypedDataSigner,
  networkPassphrase: string,
  validUntilLedger: number,
): Promise<xdr.SorobanAuthorizationEntry[]> {
  const out: xdr.SorobanAuthorizationEntry[] = [];
  for (const e of entries) {
    if (inspectAuthEntry(e).address !== account) {
      out.push(e);
      continue;
    }
    out.push(
      await authorizeEntry(
        e,
        async (_preimage, payload) => {
          const sig = await signTypedData(evmAuthTypedData(new Uint8Array(payload), account));
          const raw = Uint8Array.from((sig.replace(/^0x/, "").match(/../g) ?? []).map((b) => parseInt(b, 16)));
          if (raw.length !== 65) throw new Error("expected a 65-byte EVM signature");
          return { signatureScVal: xdr.ScVal.scvBytes(Buffer.from(raw)) };
        },
        validUntilLedger,
        networkPassphrase,
      ),
    );
  }
  return out;
}
