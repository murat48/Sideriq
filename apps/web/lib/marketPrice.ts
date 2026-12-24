"use client";
/**
 * Real market prices for display, read from Reflector's foreign-exchange oracle on Stellar MAINNET.
 * Reads only: unsigned simulations with an empty throwaway source, no wallet, no transaction. The testnet
 * contracts cannot see these prices; they use the registry's testnet feeds (`spotPrice`).
 */
import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

const ORACLE = "CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC"; // 14 decimals, 5-minute records, about a day kept
const TO_7 = 10n ** 7n;
const servers = ["https://mainnet.sorobanrpc.com", "https://soroban-rpc.mainnet.stellar.gateway.fm"].map((u) => new rpc.Server(u));
const SYMBOL: Record<string, string> = { TGOLD: "XAU", TEUR: "EUR" }; // Reflector has no silver
const source = Keypair.random().publicKey();

export const hasMarket = (id: string) => id in SYMBOL;

async function call(fn: "price" | "lastprice", id: string, args: xdr.ScVal[] = []): Promise<{ t: number; price: bigint } | null> {
  const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(SYMBOL[id])]);
  const tx = new TransactionBuilder(new Account(source, "0"), { fee: BASE_FEE, networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.invokeContractFunction({ contract: ORACLE, function: fn, args: [asset, ...args] }))
    .setTimeout(30)
    .build();
  for (const [i, s] of servers.entries()) {
    try {
      const sim = await s.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) return null;
      const r = sim.result && (scValToNative(sim.result.retval) as { price: bigint; timestamp: bigint } | null);
      return r ? { t: Number(r.timestamp), price: r.price / TO_7 } : null;
    } catch (e) {
      if (i === servers.length - 1) throw e;
    }
  }
  return null;
}

export const marketNow = (id: string) => call("lastprice", id);
/** `t` must be a multiple of 300 seconds. */
export const marketAt = (id: string, t: number) => call("price", id, [nativeToScVal(BigInt(t), { type: "u64" })]);
