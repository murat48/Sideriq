import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, keyPairFromSeed, signPayload, verifyPayload, signedMessage, PK_LEN, SIG_LEN } from "../src/mldsa.ts";
import { payout, requiredCollateral, premiumFor, S7, parse7, fmt7 } from "../src/math.ts";
import { encodeOrder, ORDER_LEN } from "../src/codec.ts";

const ACCT = "CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V";

test("ml-dsa-65 sizes and binding", () => {
  const kp = generateKeyPair();
  assert.equal(kp.publicKey.length, PK_LEN);
  const payload = new Uint8Array(32).fill(9);
  const sig = signPayload(kp.secretKey, payload, ACCT);
  assert.equal(sig.length, SIG_LEN);
  assert.ok(verifyPayload(kp.publicKey, payload, ACCT, sig));
  assert.ok(!verifyPayload(kp.publicKey, new Uint8Array(32).fill(8), ACCT, sig));
  assert.ok(!verifyPayload(kp.publicKey, payload, "CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3", sig));
  assert.ok(!verifyPayload(keyPairFromSeed(new Uint8Array(32)).publicKey, payload, ACCT, sig));
});

test("spec §4.2 table", () => {
  const p = { kind: "PutSpread" as const, strikeHigh: 3800n * S7, strikeLow: 3400n * S7 };
  const q = S7 / 4n;
  assert.equal(requiredCollateral(p, q, S7), 100n * S7);
  assert.equal(premiumFor(q, 48n * S7, S7), 12n * S7);
  for (const [s, pay] of [[4000n, 0n], [3600n, 50n], [3400n, 100n], [3000n, 100n]])
    assert.equal(payout(p, q, s * S7, S7), pay * S7);
});

test("amount parsing", () => {
  assert.equal(parse7("12.5"), 125_000_000n);
  assert.equal(fmt7(125_000_000n), "12.50");
  assert.throws(() => parse7("1.12345678"));
});

test("order codec length", () => {
  const z = new Uint8Array(32);
  const b = encodeOrder({
    orderId: z, ownerType: 0, owner: z, instrument: "TGOLD", orderType: 2, amountIn: 1n, limitPrice: 1n, minOut: 2n,
    payoffType: 2, strikeHigh: 2n, strikeLow: 1n, protectQty: 1n, maxPremium: 1n, expiryMin: 0n, expiryMax: 1n, deadline: 1n,
    fundingRef: z, refundTo: z, policyHash: z,
  });
  assert.equal(b.length, ORDER_LEN);
  assert.equal(b[79], 2);
});

test("signed message matches the Rust contract test vector", () => {
  const m = signedMessage(new Uint8Array(32).fill(9), ACCT);
  assert.equal(
    Buffer.from(m).toString("hex"),
    "09".repeat(32) + "00000012" + "00000001" + "94c311f9c3d370df85460a1ea895fd2bc3adff7a181327b666da29539174a2cf",
  );
});
