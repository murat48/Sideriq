"use client";
/**
 * Real market prices for display, read from Reflector's oracles on Stellar MAINNET.
 * Reads only: the oracle's stored records (`getLedgerEntries`), no wallet, no transaction. Not its `price` function: that is
 * a simulation, and the free servers refuse those with "preflight queue full" when they are busy. The testnet contracts
 * cannot see these prices; they use the registry's testnet feeds (`spotPrice`), into which scripts/ts/price-relay.ts posts
 * the same sources.
 */
import { Address, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

// both: 14 decimals, 5-minute records, about a day kept
const FX = "CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC"; // in USD
const DEX = "CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M"; // Stellar DEX, in USDC
const USTRY = "CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR"; // Etherfuse USTRY's mainnet contract
const TO_7 = 10n ** 7n;
const servers = ["https://mainnet.sorobanrpc.com", "https://soroban-rpc.mainnet.stellar.gateway.fm"].map((u) => new rpc.Server(u));
/** These free servers sometimes stall or refuse: both are asked at once and the first answer counts. */
const PATIENCE_MS = 10_000;
async function ask(keys: xdr.LedgerKey[]) {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("the price servers did not answer in time")), PATIENCE_MS)));
  return Promise.race([Promise.any(servers.map((s) => s.getLedgerEntries(...keys))), late]).finally(() => clearTimeout(timer));
}
// Reflector has no silver. `name`: under which the oracle stores the asset's position in its records
const FEED: Record<string, { oracle: string; name: string }> = {
  TGOLD: { oracle: FX, name: "XAU" },
  TEUR: { oracle: FX, name: "EUR" },
  TBOND: { oracle: DEX, name: USTRY },
};

export const hasMarket = (id: string) => id in FEED;

/** One 5-minute record: a bit per asset (highest bit first) that has a price, and only those prices. */
interface Update { mask: Uint8Array; prices: bigint[] }
export function priceIn(u: Update | null | undefined, asset: number): bigint | null {
  const has = (i: number) => (u!.mask[i >> 3] >> (7 - (i & 7))) & 1;
  if (!u || !has(asset)) return null;
  let at = 0;
  for (let i = 0; i < asset; i++) at += has(i);
  return u.prices[at] ? u.prices[at] / TO_7 : null;
}

/** The oracle's own state and the records of the given times (seconds), in one request, tried twice. */
async function stored(oracle: string, times: number[]) {
  const contract = Address.fromString(oracle).toScAddress();
  const key = (k: xdr.ScVal, durability: xdr.ContractDataDurability) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract, key: k, durability }));
  const keys = [
    key(xdr.ScVal.scvLedgerKeyContractInstance(), xdr.ContractDataDurability.persistent),
    ...times.map((t) => key(nativeToScVal(BigInt(t) * 1000n, { type: "u64" }), xdr.ContractDataDurability.temporary)),
  ];
  const r = await ask(keys).catch(() => new Promise((ok) => setTimeout(ok, 1_500)).then(() => ask(keys)));
  const state = new Map<unknown, unknown>(), at = new Map<number, Update>();
  for (const { val } of r.entries) {
    if (val.type !== "contractData") continue;
    const { key: k, val: v } = val.contractData;
    if (v.type === "scvContractInstance") for (const m of v.instance.storage ?? []) state.set(scValToNative(m.key), scValToNative(m.val));
    else at.set(Number((scValToNative(k) as bigint) / 1000n), scValToNative(v) as Update);
  }
  return { state, at };
}

export interface MarketPrice { t: number; price: bigint }

/** The newest price, and the ones recorded at `times` (multiples of 300 seconds; those without a record are left out). */
export async function marketPrices(id: string, times: number[]): Promise<{ last: MarketPrice | null; past: MarketPrice[] }> {
  const { state, at } = await stored(FEED[id].oracle, times);
  const asset = state.get(FEED[id].name);
  if (typeof asset !== "number") throw new Error("the price record could not be read");
  const pick = (t: number, u: Update | undefined) => {
    const price = priceIn(u, asset);
    return price ? [{ t, price }] : [];
  };
  const cache = (state.get("cache") ?? []) as [bigint, Update][];
  const newest = cache.map(([ms, u]) => ({ t: Number(ms / 1000n), u })).sort((a, b) => b.t - a.t);
  return { last: newest.flatMap(({ t, u }) => pick(t, u))[0] ?? null, past: times.flatMap((t) => pick(t, at.get(t))) };
}
