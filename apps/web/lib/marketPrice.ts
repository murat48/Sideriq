"use client";
/**
 * Real market prices for display, read from Reflector's oracles on Stellar MAINNET.
 * Reads only: unsigned simulations with an empty throwaway source, no wallet, no transaction. The testnet
 * contracts cannot see these prices; they use the registry's
 * testnet feeds (`spotPrice`), into which scripts/ts/price-relay.ts posts the same sources.
 */
import { Account, Address, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

// both: 14 decimals, 5-minute records, about a day kept
const FX = "CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC"; // in USD
const DEX = "CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M"; // Stellar DEX, in USDC
const USTRY = "CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR"; // Etherfuse USTRY's mainnet contract
const TO_7 = 10n ** 7n;
const servers = ["https://mainnet.sorobanrpc.com", "https://soroban-rpc.mainnet.stellar.gateway.fm"].map((u) => new rpc.Server(u));
/** These free servers sometimes stall instead of failing; after this long the next one is asked. */
const PATIENCE_MS = 3_000;
let first = 0; // the server that answered last is asked first
const inTime = <T,>(p: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("the price server did not answer in time")), PATIENCE_MS)))]).finally(() => clearTimeout(timer));
};
const other = (s: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(s)]);
// Reflector has no silver
const FEED: Record<string, { oracle: string; asset: xdr.ScVal }> = {
  TGOLD: { oracle: FX, asset: other("XAU") },
  TEUR: { oracle: FX, asset: other("EUR") },
  TBOND: { oracle: DEX, asset: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), new Address(USTRY).toScVal()]) },
};
const source = Keypair.random().publicKey();

export const hasMarket = (id: string) => id in FEED;

async function call(fn: "price" | "lastprice", id: string, args: xdr.ScVal[] = []): Promise<{ t: number; price: bigint } | null> {
  const { oracle, asset } = FEED[id];
  const tx = new TransactionBuilder(new Account(source, "0"), { fee: BASE_FEE, networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.invokeContractFunction({ contract: oracle, function: fn, args: [asset, ...args] }))
    .setTimeout(30)
    .build();
  const order = servers.map((_, i) => (first + i) % servers.length);
  for (const [n, i] of order.entries()) {
    try {
      const sim = await inTime(servers[i].simulateTransaction(tx));
      first = i;
      if (rpc.Api.isSimulationError(sim)) return null;
      const r = sim.result && (scValToNative(sim.result.retval) as { price: bigint; timestamp: bigint } | null);
      return r ? { t: Number(r.timestamp), price: r.price / TO_7 } : null;
    } catch (e) {
      if (n === servers.length - 1) throw e;
    }
  }
  return null;
}

export const marketNow = (id: string) => call("lastprice", id);
/** `t` must be a multiple of 300 seconds. */
export const marketAt = (id: string, t: number) => call("price", id, [nativeToScVal(BigInt(t), { type: "u64" })]);
