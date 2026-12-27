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

test("encodeOrder reproduces the shared EVM/Rust vector", async () => {
  const { readFileSync } = await import("node:fs");
  const hex = readFileSync(new URL("./vector_order_v1.hex", import.meta.url), "utf8").trim();
  const f = (b: number) => new Uint8Array(32).fill(b);
  const S = 10_000_000n;
  const out = encodeOrder({
    orderId: f(0xab), ownerType: 0, owner: f(0x22), instrument: "TGOLD", orderType: 2,
    amountIn: 1000n * S, limitPrice: 4000n * S, minOut: S / 4n, payoffType: 2, strikeHigh: 3800n * S, strikeLow: 3400n * S,
    protectQty: S / 4n, maxPremium: 12n * S, expiryMin: 1_802_592_000n, expiryMax: 1_802_764_800n, deadline: 1_800_003_600n,
    fundingRef: f(0), refundTo: f(0x33), policyHash: f(0x44),
  });
  assert.equal(Buffer.from(out).toString("hex"), hex);
});

test("EVM account EIP-712 digest matches the Rust contract / ethers vector", async () => {
  const { evmAuthDigest, evmAuthTypedData, evmOwnerBytes } = await import("../src/evm.ts");
  const payload = Uint8Array.from({ length: 32 }, (_, i) => i);
  const account = "CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC";
  const d = Buffer.from(evmAuthDigest(payload, account)).toString("hex");
  assert.equal(d, "a61a959712e04c200360c5c5c85f042f853f66afa057225fb96f4e9b393ca335");
  const td = JSON.parse(evmAuthTypedData(payload, account));
  assert.equal(td.primaryType, "StellarAuthorization");
  assert.equal(td.message.account, account);
  assert.equal(evmOwnerBytes("0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A").length, 20);
});

test("pricing: known Black-Scholes value, spread bounds and vol", async () => {
  const { putValue, spreadValue, realizedVol, quotePremium } = await import("../src/pricing.ts");
  assert.ok(Math.abs(putValue(100, 100, 1, 0.2) - 7.96557) < 1e-4); // r = 0 reference value
  assert.equal(putValue(90, 100, 0, 0.2), 10); // intrinsic at expiry
  const v = spreadValue(41, 40.5, 37, 30 / 365, 0.5);
  assert.ok(v > 0 && v < 3.5 && v < putValue(41, 40.5, 30 / 365, 0.5));
  assert.equal(realizedVol([1, 1, 1, 1]), 0);
  assert.throws(() => realizedVol([1, 0, 1]));
  const q = { spot: 41n * S7, high: 405_000_000n, low: 370_000_000n, secs: 30 * 86400, marginBps: 0 };
  assert.ok(quotePremium({ ...q, vol: 0.5 }) > quotePremium({ ...q, vol: 0.25 }));
  assert.ok(quotePremium({ ...q, vol: 0.5, marginBps: 1000 }) > quotePremium({ ...q, vol: 0.5 }));
});

test("pricing: expiries skip closed markets, and stale offers are replaced", async () => {
  const { expiryOn, nextExpiry, requoteReason } = await import("../src/pricing.ts");
  const at = (s: string) => Date.parse(s) / 1000;
  assert.equal(nextExpiry(at("2026-12-22T09:00:00Z"), 3), at("2026-12-28T15:00:00Z")); // 25th, then a weekend
  assert.equal(nextExpiry(at("2026-12-22T09:00:00Z"), 30), at("2027-01-21T15:00:00Z"));
  assert.equal(expiryOn(at("2026-12-26T00:00:00Z")), at("2026-12-28T15:00:00Z"));
  assert.equal(expiryOn(at("2026-12-28T15:00:00Z")), at("2026-12-28T15:00:00Z"));
  const o = { premium: 100n, fair: 110n, remaining: 50n, target: 100n, validSecs: 9 * 86400 };
  assert.equal(requoteReason(o), null);
  assert.match(requoteReason({ ...o, fair: 116n })!, /15%/);
  assert.match(requoteReason({ ...o, fair: 84n })!, /15%/);
  assert.match(requoteReason({ ...o, remaining: 24n })!, /capacity/);
  assert.match(requoteReason({ ...o, validSecs: 86400 })!, /soon/);
});

test("pricing: guaranteed-price levels and the most a buyer can lose", async () => {
  const { TERMS, levelOf, maxLoss, nextExpiry, termOf } = await import("../src/pricing.ts");
  // every start day over a year: each term is recognised again and stays within the registry's 90 days
  for (let i = 0; i < 366; i++) {
    const now = Date.parse("2026-12-23T07:00:00Z") / 1000 + i * 86400;
    TERMS.forEach((days, t) => {
      const secs = nextExpiry(now, days) - now;
      assert.equal(termOf(secs), t);
      assert.ok(secs < 90 * 86400);
    });
  }
  const u = 10_000_000n;
  assert.deepEqual([3600n, 3500n, 3400n].map((k) => levelOf("TGOLD", k * u, 3655n * u)), [0, 1, 2]);
  assert.equal(levelOf("TEUR", 10_550_000n, 10_703_000n), 1);
  // pay 1000 + 13.6, hold and guarantee 0.27 oz at 3500 = 945
  assert.equal(maxLoss({ paid: 1000n * u, premium: 136_000_000n, qty: 2_700_000n, strike: 3500n * u, unitScale: u }), 686_000_000n);
  assert.equal(maxLoss({ paid: 100n, premium: 0n, qty: u, strike: 200n, unitScale: u }), 0n);
});

test("auto-buy: worst case, offer choice and money split stay inside the signed terms", async () => {
  const { PLAN_LEVELS, planFloor, planOffers, planSpend, planSplit, planTerms } = await import("../src/plan.ts");
  const u = 10_000_000n;
  const spot = 3570n * u;
  const t = planTerms({ instrument: "TGOLD", level: 0, daily: 50n * u, runs: 7 });
  assert.equal(t.then_buy, null);
  assert.equal(planTerms({ ...{ instrument: "TGOLD", level: 0, daily: u, runs: 1 }, thenBuy: "TBOND" }).then_buy, null); // nothing is sold, so nothing follows
  assert.equal(planTerms({ instrument: "TGOLD", level: 0, daily: u, runs: 1, takeProfitBps: 500, thenBuy: "TBOND" }).then_buy, "TBOND");
  assert.equal(planFloor(t), 469_633_663n); // $46.96 of every $50, after the 0.2% fee
  assert.equal(planFloor(t, 0) / u, 47n);
  for (const id of Object.keys(PLAN_LEVELS)) {
    const f = [0, 1, 2].map((level) => planFloor(planTerms({ instrument: id, level, daily: 50n * u, runs: 1 })));
    assert.ok(f[0] > f[1] && f[1] > f[2] && f[2] > 40n * u);
  }

  // without a guarantee the limits of the put are 0, and all but the fee is spent (the contract's own bounds)
  const plain = planTerms({ instrument: "TGOLD", level: null, daily: 50n * u, runs: 7 });
  assert.deepEqual([plain.with_put, plain.min_strike_bps, plain.max_premium_bps, plain.term_min, plain.term_max], [false, 0, 0, 0, 30 * 86400]);
  assert.equal(t.with_put, true);
  for (let i = 0n; i < 400n; i++) {
    const daily = u + i * 7_654_321n, s = planSpend(daily), fee = (s * 20n) / 10_000n;
    assert.ok(s + fee <= daily && daily - s - fee <= 2n && s >= daily - (daily * 20n) / 10_000n);
  }

  const now = 1_800_000_000;
  const offer = (id: number, strike: bigint, premium: bigint, days = 7, extra = {}) => ({
    id: BigInt(id), instrument: "TGOLD", payoff: ["Put", strike * u], qty_total: u, qty_filled: 0n, premium_per_unit: premium * u,
    expiry: BigInt(now + days * 86400), valid_until: BigInt(now + (days - 1) * 86400), designated_buyer: null, status: ["Open"], ...extra,
  });
  const book = [
    offer(1, 3500n, 25n), offer(2, 3400n, 5n), offer(3, 3300n, 1n), offer(4, 3500n, 24n, 8), offer(5, 3500n, 1n, 3), offer(6, 3500n, 80n, 30),
    offer(7, 3500n, 1n, 7, { designated_buyer: "G" }), offer(8, 3500n, 1n, 7, { qty_filled: u }), offer(9, 3500n, 1n, 7, { status: ["Cancelled"] }),
  ];
  const ids = (level: number) => planOffers(book, "TGOLD", planTerms({ instrument: "TGOLD", level, daily: 50n * u, runs: 7 }), spot, u / 50n, now).map((o) => Number(o.id));
  assert.deepEqual(ids(0), [4, 1]);
  assert.deepEqual(ids(1), [2, 4, 1]);
  assert.deepEqual(ids(2), [3, 2, 4, 1]);

  // any venue price and premium: the premium for everything received fits, and stays under the cap
  for (let i = 0n; i < 400n; i++) {
    const daily = 1n * u + i * 7_654_321n;
    const out = (daily * u) / (3400n * u + i * u);
    const premium = i * 2_000_000n;
    const s = planSplit({ daily, max_premium_bps: 200 }, out, premium);
    const cap = (daily * 200n) / 10_000n, fee = (daily * 20n) / 10_000n;
    if (s === null) { assert.ok(out * premium > cap * u * 98n / 100n); continue; }
    const pays = ((out * s) / daily * premium + u - 1n) / u;
    assert.ok(s >= daily - cap - fee && s < daily && pays <= cap && s + (s * 20n) / 10_000n + pays <= daily, `${i}`);
    const free = planSplit({ daily, max_premium_bps: 200 }, out, premium, 0); // plans of the first contract
    assert.ok(free === null || (free >= s && free >= daily - cap && free + ((out * free) / daily * premium + u - 1n) / u <= daily));
  }
});

test("a shared gain is balanced by the part the owner keeps", async () => {
  const { SHARE_VOL, balancedKeep, spreadValue } = await import("../src/pricing.ts");
  const DAY = 86400;
  // $200 of gold, at most $20 lost: about $19, $17 and $12 are kept for a week, a month and three months
  assert.deepEqual([7, 30, 85].map((d) => Math.round(balancedKeep(1000, d * DAY, SHARE_VOL.TGOLD)! / 50)), [19, 17, 12]);
  for (const vol of Object.values(SHARE_VOL)) for (const loss of [200, 500, 1000, 2000]) {
    let last = loss;
    for (const d of [1, 7, 30, 60, 89]) {
      const k = balancedKeep(loss, d * DAY, vol) ?? 0;
      assert.ok(k >= 0 && k <= last && k % 10 === 0, `${vol} ${loss} ${d}: ${k}`); // longer: the owner keeps less
      last = k;
    }
  }
  assert.equal(balancedKeep(200, 85 * DAY, SHARE_VOL.TGOLD), null);
  // against an independent model with the same spread: the fall is worth about half of the rise beyond the kept part
  const T = 85 / 365, k = balancedKeep(1000, 85 * DAY, 0.2)! / 100;
  const fall = spreadValue(100, 90, 0, T, 0.2), rise = spreadValue(100, 100 + k, 0, T, 0.2) - k; // put-call parity
  assert.ok(Math.abs(fall / (rise / 2) - 1) < 0.35, `${fall} ${rise / 2}`);
});
