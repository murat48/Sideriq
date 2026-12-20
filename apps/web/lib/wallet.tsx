"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import * as freighter from "@stellar/freighter-api";
import { PASSPHRASE } from "./config";
import { hex, unhex, type SmartSigner, type Signer } from "./stellar";

/**
 * Wallet state:
 *  - `address`: the Freighter G-account. It pays fees and signs ordinary auth.
 *  - `smart`: an optional ML-DSA-65 smart account (C-address) whose secret key
 *    is held only in this browser's localStorage. This is a TESTNET demo
 *    convenience. A production signer belongs in a hardware or OS keystore.
 *  - `actAs`: who acts in trading flows: the G-account ("wallet") or the
 *    smart account ("smart").
 */
interface StoredSmart {
  account: string;
  publicKey: string;
  secretKey: string;
}

interface WalletCtx {
  address: string | null;
  connecting: boolean;
  error: string | null;
  connect(): Promise<void>;
  disconnect(): void;
  sign: Signer;
  smart: (SmartSigner & { publicKey: Uint8Array }) | null;
  setSmart(s: StoredSmart | null): void;
  actAs: "wallet" | "smart";
  setActAs(a: "wallet" | "smart"): void;
  /** The address that owns orders/positions in trading flows. */
  actor: string | null;
}

const Ctx = createContext<WalletCtx | null>(null);
const SMART_KEY = "sideriq.testnet.smartAccount.v1";

export function WalletProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [smartRaw, setSmartRaw] = useState<StoredSmart | null>(null);
  const [actAs, setActAsState] = useState<"wallet" | "smart">("wallet");

  useEffect(() => {
    try {
      const s = localStorage.getItem(SMART_KEY);
      if (s) setSmartRaw(JSON.parse(s));
      const a = localStorage.getItem("sideriq.actAs");
      if (a === "smart" || a === "wallet") setActAsState(a);
    } catch {
      /* ignore */
    }
    (async () => {
      try {
        const c = await freighter.isConnected();
        if (!c.isConnected) return;
        const allowed = await freighter.isAllowed();
        if (!allowed.isAllowed) return;
        const r = await freighter.getAddress();
        if (r.address) setAddress(r.address);
      } catch {
        /* Freighter not installed */
      }
    })();
  }, []);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      const c = await freighter.isConnected();
      if (!c.isConnected) throw new Error("Freighter is not installed. Get it at freighter.app, then switch it to Testnet.");
      const r = await freighter.requestAccess();
      if (r.error) throw new Error(String(r.error.message ?? r.error));
      const net = await freighter.getNetworkDetails();
      if (net.networkPassphrase && net.networkPassphrase !== PASSPHRASE) {
        throw new Error("Freighter is not on Testnet. Switch network to Testnet and retry.");
      }
      setAddress(r.address);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setConnecting(false);
    }
  }, []);

  const sign: Signer = useCallback(
    async (txXdr: string) => {
      if (!address) throw new Error("Connect a wallet first");
      const r = await freighter.signTransaction(txXdr, { networkPassphrase: PASSPHRASE, address });
      if (r.error) throw new Error(String(r.error.message ?? r.error));
      return r.signedTxXdr;
    },
    [address],
  );

  const setSmart = useCallback((s: StoredSmart | null) => {
    setSmartRaw(s);
    if (s) localStorage.setItem(SMART_KEY, JSON.stringify(s));
    else localStorage.removeItem(SMART_KEY);
  }, []);

  const setActAs = useCallback((a: "wallet" | "smart") => {
    setActAsState(a);
    localStorage.setItem("sideriq.actAs", a);
  }, []);

  const smart = useMemo(
    () => (smartRaw ? { account: smartRaw.account, secretKey: unhex(smartRaw.secretKey), publicKey: unhex(smartRaw.publicKey) } : null),
    [smartRaw],
  );
  const effectiveActAs = actAs === "smart" && smart ? "smart" : "wallet";
  const actor = effectiveActAs === "smart" ? smart!.account : address;

  const value: WalletCtx = {
    address,
    connecting,
    error,
    connect,
    disconnect: () => setAddress(null),
    sign,
    smart,
    setSmart,
    actAs: effectiveActAs,
    setActAs,
    actor,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("WalletProvider missing");
  return c;
}

export const storeSmart = (account: string, publicKey: Uint8Array, secretKey: Uint8Array): StoredSmart => ({
  account,
  publicKey: hex(publicKey),
  secretKey: hex(secretKey),
});
