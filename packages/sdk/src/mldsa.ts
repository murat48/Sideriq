/**
 * ML-DSA-65 (FIPS 204) signer for the SIDERIQ smart account.
 *
 * Uses @noble/post-quantum (audited-style, dependency-light implementation
 * of FIPS 204). Keys are generated from cryptographic randomness. The
 * secret key never leaves the caller; nothing here logs or transmits it.
 *
 * Signed message = 32-byte Soroban authorization payload || XDR(ScAddress of
 * the smart account), with FIPS 204 context "SIDERIQ/smart-account/auth/v1".
 * This must match contracts/stellar/contracts/smart_account (signed_message).
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Address, authorizeEntry, inspectAuthEntry, xdr } from "@stellar/stellar-sdk";

export const AUTH_CONTEXT = new TextEncoder().encode("SIDERIQ/smart-account/auth/v1");
export const PK_LEN = 1952;
export const SIG_LEN = 3309;

export interface MlDsaKeyPair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/** Generate a fresh ML-DSA-65 key pair from the platform CSPRNG. */
export function generateKeyPair(): MlDsaKeyPair {
  const seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  const kp = ml_dsa65.keygen(seed);
  seed.fill(0);
  return kp;
}

/** Deterministic key pair from a 32-byte seed (tests and documented recovery only). */
export function keyPairFromSeed(seed: Uint8Array): MlDsaKeyPair {
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  return ml_dsa65.keygen(seed);
}

export function signedMessage(payload: Uint8Array, account: string): Uint8Array {
  if (payload.length !== 32) throw new Error("payload must be 32 bytes");
  // Soroban's `Address::to_xdr` serialises the ScVal (SCV_ADDRESS tag + ScAddress).
  const addr = Address.fromString(account).toScVal().toXDR();
  const m = new Uint8Array(32 + addr.length);
  m.set(payload, 0);
  m.set(addr, 32);
  return m;
}

export function signPayload(secretKey: Uint8Array, payload: Uint8Array, account: string): Uint8Array {
  const sig = ml_dsa65.sign(signedMessage(payload, account), secretKey, { context: AUTH_CONTEXT });
  if (sig.length !== SIG_LEN) throw new Error("unexpected ML-DSA-65 signature length");
  return sig;
}

export function verifyPayload(publicKey: Uint8Array, payload: Uint8Array, account: string, sig: Uint8Array): boolean {
  return ml_dsa65.verify(sig, signedMessage(payload, account), publicKey, { context: AUTH_CONTEXT });
}

export type Role = "Owner" | "Recovery";

/** `AuthSig { role, sig }` as the contract's ScVal (struct = sorted symbol map). */
export function authSigScVal(role: Role, sig: Uint8Array): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("role"), val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(role)]) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("sig"), val: xdr.ScVal.scvBytes(Buffer.from(sig)) }),
  ]);
}

/**
 * Sign every authorization entry that belongs to `account` (a SIDERIQ smart
 * account C-address) with ML-DSA-65. Uses the SDK's `authorizeEntry`, which
 * builds the correct preimage for both `SOROBAN_CREDENTIALS_ADDRESS` and the
 * Protocol 30 `SOROBAN_CREDENTIALS_ADDRESS_V2` (CAP-71, address-bound
 * preimage). The 32-byte payload it hands us is what the host passes to
 * `__check_auth`. Other entries are returned unchanged.
 */
export async function signSmartAccountEntries(
  entries: xdr.SorobanAuthorizationEntry[],
  account: string,
  secretKey: Uint8Array,
  networkPassphrase: string,
  validUntilLedger: number,
  role: Role = "Owner",
): Promise<xdr.SorobanAuthorizationEntry[]> {
  return Promise.all(
    entries.map((e) => {
      const info = inspectAuthEntry(e);
      if (info.address !== account) return e;
      return authorizeEntry(
        e,
        async (_preimage, payload) => ({ signatureScVal: authSigScVal(role, signPayload(secretKey, payload, account)) }),
        validUntilLedger,
        networkPassphrase,
      );
    }),
  );
}
