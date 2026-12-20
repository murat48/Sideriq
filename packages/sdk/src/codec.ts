/**
 * SIDERIQ cross-chain payload v1. Byte-for-byte mirror of
 * contracts/stellar-lz/gateway/src/codec.rs and contracts/evm/src/SideriqCodec.sol.
 */
export const VERSION = 1;
export const KIND_ORDER = 1;
export const KIND_CANCEL = 2;
export const KIND_ACK = 0x81;
export const ORDER_LEN = 313;
export const ACK_LEN = 67;
export const ACK_STATUS = { 1: "RECEIVED", 2: "FUNDED", 3: "EXECUTED", 4: "CANCELLED" } as const;

export interface OrderIntent {
  orderId: Uint8Array; // 32
  ownerType: 0 | 1;
  owner: Uint8Array; // 32
  instrument: string; // [A-Z0-9_]{1,12}
  orderType: 1 | 2;
  amountIn: bigint;
  limitPrice: bigint;
  minOut: bigint;
  payoffType: 0 | 1 | 2;
  strikeHigh: bigint;
  strikeLow: bigint;
  protectQty: bigint;
  maxPremium: bigint;
  expiryMin: bigint;
  expiryMax: bigint;
  deadline: bigint;
  fundingRef: Uint8Array;
  refundTo: Uint8Array;
  policyHash: Uint8Array;
}

function be(v: bigint, n: number): Uint8Array {
  if (v < 0n || v >= 1n << BigInt(8 * n)) throw new Error("out of range");
  const b = new Uint8Array(n);
  for (let i = n - 1; i >= 0; i--) {
    b[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return b;
}
function rd(b: Uint8Array, o: number, n: number): bigint {
  let v = 0n;
  for (let i = 0; i < n; i++) v = (v << 8n) | BigInt(b[o + i]);
  return v;
}
const b32 = (x: Uint8Array) => {
  if (x.length !== 32) throw new Error("expected 32 bytes");
  return x;
};

export function encodeOrder(o: OrderIntent): Uint8Array {
  if (!/^[A-Z0-9_]{1,12}$/.test(o.instrument)) throw new Error("bad instrument");
  const inst = new Uint8Array(12);
  inst.set(new TextEncoder().encode(o.instrument));
  const parts = [
    Uint8Array.of(VERSION, KIND_ORDER), b32(o.orderId), Uint8Array.of(o.ownerType), b32(o.owner), inst,
    Uint8Array.of(o.orderType), be(o.amountIn, 16), be(o.limitPrice, 16), be(o.minOut, 16),
    Uint8Array.of(o.payoffType), be(o.strikeHigh, 16), be(o.strikeLow, 16), be(o.protectQty, 16), be(o.maxPremium, 16),
    be(o.expiryMin, 8), be(o.expiryMax, 8), be(o.deadline, 8), b32(o.fundingRef), b32(o.refundTo), b32(o.policyHash),
  ];
  const out = new Uint8Array(ORDER_LEN);
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  if (i !== ORDER_LEN) throw new Error("layout");
  return out;
}

export function decodeAck(b: Uint8Array) {
  if (b.length !== ACK_LEN || b[0] !== VERSION || b[1] !== KIND_ACK) throw new Error("not a SIDERIQ v1 ACK");
  return {
    orderId: b.slice(2, 34),
    status: b[34] as keyof typeof ACK_STATUS,
    stellarOrder: rd(b, 35, 8),
    amount: rd(b, 43, 16),
    optionPosition: rd(b, 59, 8),
  };
}

export function encodeCancel(orderId: Uint8Array): Uint8Array {
  const b = new Uint8Array(34);
  b[0] = VERSION;
  b[1] = KIND_CANCEL;
  b.set(b32(orderId), 2);
  return b;
}
