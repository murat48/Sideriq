"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { PASSPHRASE } from "./config";
import { unhex, type SmartSigner, type Signer } from "./stellar";
import { useEvmWallet } from "./evm";

/**
 * Wallet state:
 *  - `address`: the G-account of the wallet picked in Stellar Wallets Kit
 *    (Freighter/Varial, xBull, Lobstr, Albedo, Rabet, Hana, WalletConnect, …).
 *    It pays fees and signs ordinary auth.
 *  - `smart`: an optional ML-DSA-65 smart account (C-address) whose secret key
 *    is held only in this browser's localStorage. This is a TESTNET demo
 *    convenience. A production signer belongs in a hardware or OS keystore.
 *  - `actAs`: who acts in trading flows: the G-account ("wallet"), the
 *    ML-DSA smart account ("smart") or the MetaMask user's Stellar account
 *    ("evm", a SIDERIQ EVM account authorised by EIP-712 signatures). With
 *    only MetaMask connected, the EVM account acts automatically.
 */
export interface StoredSmart {
  account: string;
  publicKey: string;
  secretKey: string;
  /** false until the user has saved the key file; the account is not used before that. Accounts from older versions have no value. */
  backedUp?: boolean;
}

interface WalletCtx {
  address: string | null;
  /** Name of the connected wallet, e.g. "Freighter", "xBull", "LOBSTR". */
  walletName: string | null;
  connecting: boolean;
  error: string | null;
  connect(): Promise<void>;
  disconnect(): void;
  sign: Signer;
  smart: (SmartSigner & { publicKey: Uint8Array }) | null;
  setSmart(s: StoredSmart | null): void;
  /** An ML-DSA account was created but its key file is not saved yet. */
  smartPending: boolean;
  /** The user saved the key file: start using the ML-DSA account. */
  confirmBackup(): void;
  actAs: ActAs;
  setActAs(a: ActAs): void;
  /** The address that owns orders/positions in trading flows. */
  actor: string | null;
  /** True when `actor` can sign actions now (a Stellar wallet, a created EVM account, or a saved ML-DSA account). */
  canAct: boolean;
}

export type ActAs = "wallet" | "smart" | "evm";

const Ctx = createContext<WalletCtx | null>(null);

/**
 * Stellar Wallets Kit, loaded on the client only: the kit touches browser
 * globals at import time and keeps its own session (selected wallet + address)
 * in localStorage, so a reload restores the connection.
 */
type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;
let kitPromise: Promise<Kit> | null = null;
function loadKit(): Promise<Kit> {
  kitPromise ??= (async () => {
    const [{ StellarWalletsKit }, { Networks }, ...m] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit/sdk"),
      import("@creit.tech/stellar-wallets-kit/types"),
      import("@creit.tech/stellar-wallets-kit/modules/albedo"),
      import("@creit.tech/stellar-wallets-kit/modules/varial"),
      import("@creit.tech/stellar-wallets-kit/modules/xbull"),
      import("@creit.tech/stellar-wallets-kit/modules/lobstr"),
      import("@creit.tech/stellar-wallets-kit/modules/rabet"),
      import("@creit.tech/stellar-wallets-kit/modules/hana"),
      import("@creit.tech/stellar-wallets-kit/modules/klever"),
      import("@creit.tech/stellar-wallets-kit/modules/onekey"),
      import("@creit.tech/stellar-wallets-kit/modules/bitget"),
      import("@creit.tech/stellar-wallets-kit/modules/fordefi"),
      import("@creit.tech/stellar-wallets-kit/modules/cactuslink"),
      import("@creit.tech/stellar-wallets-kit/modules/dcent"),
      import("@creit.tech/stellar-wallets-kit/modules/scopuly"),
      import("@creit.tech/stellar-wallets-kit/modules/ghostsig"),
    ]);
    const [albedo, varial, xbull, lobstr, rabet, hana, klever, onekey, bitget, fordefi, cactus, dcent, scopuly, ghostsig] = m;
    // The kit's defaultModules() minus MetaMask: its Stellar adapter opens a connection to the
    // MetaMask extension as soon as it is constructed (an unhandled "Failed to connect to MetaMask"
    // when MetaMask is absent) and creates its session on Stellar mainnet only, so it cannot
    // serve this testnet app. MetaMask is still used on the EVM side of the Cross-chain page.
    StellarWalletsKit.init({
      network: Networks.TESTNET,
      modules: [
        new albedo.AlbedoModule(),
        new varial.VarialModule(),
        new xbull.xBullModule(),
        new lobstr.LobstrModule(),
        new rabet.RabetModule(),
        new hana.HanaModule(),
        new klever.KleverModule(),
        new onekey.OneKeyModule(),
        new bitget.BitgetModule(),
        new fordefi.FordefiModule(),
        new cactus.CactusLinkModule(),
        new dcent.DcentModule(),
        new scopuly.ScopulyModule(),
        new ghostsig.GhostsigModule(),
      ],
    });
    return StellarWalletsKit;
  })();
  return kitPromise;
}
const errMsg = (e: unknown) =>
  e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
const SMART_KEY = "sideriq.testnet.smartAccount.v1";

export function WalletProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [smartRaw, setSmartRaw] = useState<StoredSmart | null>(null);
  const [actAs, setActAsState] = useState<ActAs>("wallet");
  const ev = useEvmWallet();

  useEffect(() => {
    try {
      const s = localStorage.getItem(SMART_KEY);
      if (s) setSmartRaw(JSON.parse(s));
      const a = localStorage.getItem("sideriq.actAs");
      if (a === "smart" || a === "wallet" || a === "evm") setActAsState(a);
    } catch {
      /* ignore */
    }
    let unsubs: (() => void)[] = [];
    let alive = true;
    (async () => {
      try {
        const kit = await loadKit();
        if (!alive) return;
        const { KitEventType } = await import("@creit.tech/stellar-wallets-kit/types");
        unsubs = [
          kit.on(KitEventType.STATE_UPDATED, (ev) => {
            setAddress(ev.payload.address ?? null);
            try {
              setWalletName(ev.payload.address ? kit.selectedModule.productName : null);
            } catch {
              setWalletName(null);
            }
          }),
          kit.on(KitEventType.DISCONNECT, () => {
            setAddress(null);
            setWalletName(null);
          }),
        ];
      } catch {
        /* kit failed to load: the app still works read-only */
      }
    })();
    return () => {
      alive = false;
      unsubs.forEach((u) => u());
    };
  }, []);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      const kit = await loadKit();
      const { address: a } = await kit.authModal();
      const name = kit.selectedModule.productName;
      // Not every wallet reports its network; when it does, it must be Testnet.
      const net = await kit.getNetwork().catch(() => null);
      if (net?.networkPassphrase && net.networkPassphrase !== PASSPHRASE) {
        await kit.disconnect().catch(() => {});
        throw new Error(`${name} is not on Testnet. Switch it to Testnet and retry.`);
      }
      setAddress(a);
      setWalletName(name);
    } catch (e) {
      const m = errMsg(e);
      // closing the modal is not an error worth showing
      if (!/clos|cancel|reject/i.test(m)) setError(m);
    } finally {
      setConnecting(false);
    }
  }, []);

  const sign: Signer = useCallback(
    async (txXdr: string) => {
      if (!address) throw new Error("Connect a wallet first");
      const kit = await loadKit();
      const name = walletName ?? "your wallet";
      const net = await kit.getNetwork().catch(() => null);
      if (net?.networkPassphrase && net.networkPassphrase !== PASSPHRASE) throw new Error(`Switch ${name} to Testnet, then try again.`);
      let r;
      try {
        r = await kit.signTransaction(txXdr, { networkPassphrase: PASSPHRASE, address });
      } catch (e) {
        throw new Error(errMsg(e));
      }
      // the wallet may have been moved to another account since it was connected; the network would refuse that signature
      if (r.signerAddress && r.signerAddress !== address)
        throw new Error(`${name} signed with another account (${r.signerAddress.slice(0, 5)}…${r.signerAddress.slice(-4)}). Choose ${address.slice(0, 5)}…${address.slice(-4)} in it, or disconnect here and connect again.`);
      return r.signedTxXdr;
    },
    [address, walletName],
  );

  const setSmart = useCallback((s: StoredSmart | null) => {
    setSmartRaw(s);
    if (s) localStorage.setItem(SMART_KEY, JSON.stringify(s));
    else localStorage.removeItem(SMART_KEY);
  }, []);

  const setActAs = useCallback((a: ActAs) => {
    setActAsState(a);
    localStorage.setItem("sideriq.actAs", a);
  }, []);

  const smart = useMemo(
    () => (smartRaw ? { account: smartRaw.account, secretKey: unhex(smartRaw.secretKey), publicKey: unhex(smartRaw.publicKey) } : null),
    [smartRaw],
  );
  const evmReady = !!ev.address && ev.stellarDeployed && !!ev.stellarAccount;
  // the ML-DSA key is in this browser, so the account can act without any wallet connected
  const smartPending = smartRaw?.backedUp === false;
  const smartReady = !!smart && !smartPending;
  const effectiveActAs: ActAs =
    actAs === "smart" && smartReady ? "smart" : actAs === "evm" && evmReady ? "evm" : address ? "wallet" : evmReady ? "evm" : smartReady ? "smart" : "wallet";
  const actor = effectiveActAs === "smart" ? smart!.account : effectiveActAs === "evm" ? ev.stellarAccount : address;
  const canAct = effectiveActAs === "evm" ? evmReady : effectiveActAs === "smart" ? smartReady : !!address;

  const value: WalletCtx = {
    address,
    walletName,
    connecting,
    error,
    connect,
    disconnect: () => {
      setAddress(null);
      setWalletName(null);
      loadKit()
        .then((k) => k.disconnect())
        .catch(() => {});
    },
    sign,
    smart,
    setSmart,
    smartPending,
    confirmBackup: () => {
      if (!smartRaw) return;
      setSmart({ ...smartRaw, backedUp: true });
      setActAs("smart");
    },
    actAs: effectiveActAs,
    setActAs,
    actor,
    canAct,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("WalletProvider missing");
  return c;
}
