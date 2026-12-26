"use client";
import type { xdr } from "@stellar/stellar-sdk";
import { invoke, type WriteResult } from "./stellar";
import { useWallet } from "./wallet";
import { useEvmWallet } from "./evm";
import { feePayer } from "./evmAccount";

/**
 * Returns a function that sends a contract call as the current actor:
 * the connected wallet's account itself, or (when "Act as: ML-DSA smart account" is
 * selected and `actorAuth` is true) with the smart account's authorization
 * entries signed by ML-DSA-65 in the browser; the local testnet fee key pays, so a
 * connected wallet (perhaps not active on testnet) is neither needed nor asked.
 * When the MetaMask user's Stellar account acts ("evm"), MetaMask signs the
 * authorization (EIP-712) and a local testnet fee key pays.
 */
export function useAct() {
  const w = useWallet();
  const ev = useEvmWallet();
  return async (contract: string, method: string, args: xdr.ScVal[], onStatus: (s: string) => void, actorAuth = true): Promise<WriteResult> => {
    if (w.actAs === "evm" && w.actor) {
      // MetaMask user's Stellar account: EIP-712 auth in MetaMask, a local fee key pays.
      const fee = await feePayer();
      return invoke({
        ...fee,
        contract,
        method,
        args,
        evm: actorAuth ? { account: w.actor, signTypedData: ev.signTypedData } : undefined,
        onStatus,
      });
    }
    const smart = w.actAs === "smart" && w.smart ? w.smart : null;
    if (!w.address && !smart) throw new Error("Connect a wallet first (it pays the network fee).");
    return invoke({
      ...(smart ? await feePayer() : { source: w.address!, sign: w.sign }),
      contract,
      method,
      args,
      smart: actorAuth && smart ? { account: smart.account, secretKey: smart.secretKey } : undefined,
      onStatus,
    });
  };
}
