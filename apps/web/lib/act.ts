"use client";
import type { xdr } from "@stellar/stellar-sdk";
import { invoke, type WriteResult } from "./stellar";
import { useWallet } from "./wallet";

/**
 * Returns a function that sends a contract call as the current actor:
 * the connected wallet's account itself, or (when "Act as: ML-DSA smart account" is
 * selected and `actorAuth` is true) with the smart account's authorization
 * entries signed by ML-DSA-65 in the browser. The connected wallet always pays the fee.
 */
export function useAct() {
  const w = useWallet();
  return async (contract: string, method: string, args: xdr.ScVal[], onStatus: (s: string) => void, actorAuth = true): Promise<WriteResult> => {
    if (!w.address) throw new Error("Connect a wallet first (it pays the network fee).");
    return invoke({
      source: w.address,
      sign: w.sign,
      contract,
      method,
      args,
      smart: actorAuth && w.actAs === "smart" && w.smart ? { account: w.smart.account, secretKey: w.smart.secretKey } : undefined,
      onStatus,
    });
  };
}
