"use client";
/**
 * EVM wallet connection for the cross-chain page (Arbitrum Sepolia).
 *
 * Wallets are discovered with EIP-6963 and the user picks one (EvmWalletDialog);
 * `window.ethereum` is only the fallback for an old MetaMask. Connecting asks the
 * wallet to switch to Arbitrum Sepolia, adding the network first if it is unknown.
 * A wallet that cannot (e.g. Phantom) still connects: its Stellar account only
 * needs EIP-712 signatures without a chain id. Only paying from Arbitrum needs it.
 * Reads (balances, intent status) use a public RPC, so they work whatever
 * network the wallet is on.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BrowserProvider, Contract, JsonRpcProvider, type Eip1193Provider } from "ethers";
import { EVM_ACCOUNTS_ENABLED, createEvmAccount, evmAccountAddress, evmAccountDeployed } from "./evmAccount";

export const ARB_SEPOLIA = {
  chainId: 421614n,
  hex: "0x66eee",
  name: "Arbitrum Sepolia",
  rpc: "https://sepolia-rollup.arbitrum.io/rpc",
  explorer: "https://sepolia.arbiscan.io",
  faucets: "https://docs.arbitrum.io/for-devs/dev-tools-and-resources/chain-info#faucets",
};

/** ETH an address needs before the TESTUSD faucet pays it (mirrors app/api/evm-faucet). */
export const MIN_FAUCET_ETH = 500_000_000_000_000n; // 0.0005 ETH

/** Read-only Arbitrum Sepolia provider, independent of the user's wallet. */
export const arbRead = new JsonRpcProvider(ARB_SEPOLIA.rpc, Number(ARB_SEPOLIA.chainId), { staticNetwork: true });

interface Eip1193 extends Eip1193Provider {
  on?: (ev: string, f: (...a: unknown[]) => void) => void;
  removeListener?: (ev: string, f: (...a: unknown[]) => void) => void;
}
interface Announced {
  info: { uuid: string; name: string; icon: string; rdns: string };
  provider: Eip1193;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

const announced = new Map<string, Announced>();
let listening = false;
function discover() {
  if (typeof window === "undefined") return;
  if (!listening) {
    window.addEventListener("eip6963:announceProvider", (e) => {
      const d = (e as CustomEvent<Announced>).detail;
      if (d?.info?.rdns) announced.set(d.info.rdns, d);
    });
    listening = true;
  }
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

const METAMASK_RDNS = ["io.metamask", "io.metamask.flask"];
export interface DetectedWallet {
  rdns: string;
  name: string;
  /** data: URI announced by the wallet */
  icon?: string;
}

/** window.ethereum, if it says it is MetaMask without being Rabby. */
function legacyMetaMask(): Eip1193 | null {
  const eth = window.ethereum as (Eip1193 & { isMetaMask?: boolean; isRabby?: boolean }) | undefined;
  return eth?.isMetaMask && !eth.isRabby ? eth : null;
}

/** EVM wallets that announced themselves through EIP-6963. */
async function detectWallets(): Promise<DetectedWallet[]> {
  discover();
  await new Promise((r) => setTimeout(r, 300));
  if (announced.size === 0 && legacyMetaMask()) return [{ rdns: "io.metamask", name: "MetaMask" }];
  return [...announced.values()].map((a) => ({
    rdns: a.info.rdns,
    name: a.info.name,
    icon: a.info.icon?.startsWith("data:image/") ? a.info.icon : undefined,
  }));
}

/**
 * The provider for exactly the wallet asked for. Never falls back to another
 * wallet, so "MetaMask" cannot silently open Rabby or a wallet that took over
 * window.ethereum. The bare window.ethereum is used only for a MetaMask request
 * when no wallet supports EIP-6963 and it says it is MetaMask without being Rabby.
 */
async function providerFor(rdns: string): Promise<{ provider: Eip1193; name: string; rdns: string } | null> {
  await detectWallets();
  const wanted = rdns === "io.metamask" ? METAMASK_RDNS : [rdns];
  for (const r of wanted) {
    const a = announced.get(r);
    if (a) return { provider: a.provider, name: a.info.name, rdns: a.info.rdns };
  }
  const eth = rdns === "io.metamask" && announced.size === 0 ? legacyMetaMask() : null;
  if (eth) return { provider: eth, name: "MetaMask", rdns };
  return null;
}

async function ensureArbSepolia(p: Eip1193) {
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ARB_SEPOLIA.hex }] });
  } catch (e) {
    const code = (e as { code?: number; data?: { originalError?: { code?: number } } }).code ?? (e as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    // wallets disagree on the code for an unknown network, so try adding it unless the user said no
    if (code === 4001 || code === -32002) throw e;
    await p.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: ARB_SEPOLIA.hex,
          chainName: ARB_SEPOLIA.name,
          nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: [ARB_SEPOLIA.rpc],
          blockExplorerUrls: [ARB_SEPOLIA.explorer],
        },
      ],
    });
  }
}

/** Switches to Arbitrum Sepolia; a wallet that does not support it gets a message saying what still works. */
async function toArbSepolia(p: Eip1193, name: string) {
  try {
    await ensureArbSepolia(p);
    if (BigInt((await p.request({ method: "eth_chainId" })) as string) === ARB_SEPOLIA.chainId) return;
  } catch (e) {
    const code = (e as { code?: number })?.code;
    if (code === 4001 || code === -32002) throw e;
  }
  throw new Error(`${name} did not switch to Arbitrum Sepolia; it may not support that network. You can still buy and sell on Stellar with it. To pay from Ethereum, use a wallet that supports Arbitrum Sepolia, such as MetaMask.`);
}

export const errText = (e: unknown) => {
  const x = e as { code?: number | string; shortMessage?: string; message?: string };
  if (x?.code === 4001 || x?.code === "ACTION_REJECTED") return "Request rejected in the wallet.";
  if (x?.code === -32002) return "A request is already open in your wallet: open the extension to continue.";
  const all = `${x?.message ?? ""} ${JSON.stringify((x as { error?: unknown })?.error ?? "")}`;
  if (/less than block base fee|max fee per gas/i.test(all)) return "The network fee rose while sending. Nothing was charged: please try again.";
  if (/insufficient funds/i.test(all)) return "Not enough ETH on Arbitrum Sepolia for the network fee.";
  return x?.shortMessage ?? x?.message ?? String(e);
};

/**
 * EIP-1559 fee caps with headroom, read from the Arbitrum RPC. Wallets sometimes
 * set maxFeePerGas to the current base fee exactly; if the base fee ticks up
 * before inclusion the node rejects the tx ("max fee per gas less than block
 * base fee"). Only the real base fee is charged, so the 2x cap costs nothing.
 */
export async function feeOverrides(): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  const b = await arbRead.getBlock("latest");
  const base = b?.baseFeePerGas ?? (await arbRead.getFeeData()).gasPrice ?? 100_000_000n;
  return { maxFeePerGas: base * 2n + 10_000_000n, maxPriorityFeePerGas: 0n };
}

/** rdns of the wallet the user connected, for a silent restore after reload. */
const KEY = "sideriq.evm.wallet";

/** Outcome of a connection: on Arbitrum Sepolia, or connected but on another network. */
type Connected = "arbitrum" | "other-network";

function useEvmWalletState() {
  const [provider, setProvider] = useState<Eip1193 | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<bigint | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Wallets found in the browser, listed in the chooser. */
  const [wallets, setWallets] = useState<DetectedWallet[]>([]);
  const [choosing, setChoosing] = useState(false);
  const chosen = useRef<((r: Connected | null) => void) | null>(null);
  const label = name ?? "Ethereum wallet";
  /** This Ethereum address's Stellar account (SIDERIQ EVM account): address, deployed?, being created? */
  const [stellarAccount, setStellarAccount] = useState<string | null>(null);
  const [stellarDeployed, setStellarDeployed] = useState(false);
  const [creatingAccount, setCreatingAccount] = useState<string | null>(null);

  useEffect(() => {
    setStellarAccount(null);
    setStellarDeployed(false);
    if (!address || !EVM_ACCOUNTS_ENABLED) return;
    let alive = true;
    Promise.all([evmAccountAddress(address), evmAccountDeployed(address)])
      .then(([a, dep]) => {
        if (!alive) return;
        setStellarAccount(a);
        setStellarDeployed(dep);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [address]);

  // Detect wallets and silently restore a previous connection (eth_accounts never prompts).
  useEffect(() => {
    let alive = true;
    (async () => {
      const found = await detectWallets();
      if (!alive) return;
      setWallets(found);
      const saved = localStorage.getItem(KEY);
      const picked = saved ? await providerFor(saved) : null;
      if (!alive || !picked) return;
      try {
        const accts = (await picked.provider.request({ method: "eth_accounts" })) as string[];
        if (!alive || !accts[0]) return;
        setProvider(picked.provider);
        setName(picked.name);
        setAddress(accts[0]);
        setChainId(BigInt((await picked.provider.request({ method: "eth_chainId" })) as string));
      } catch {
        /* ignore */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!provider?.on) return;
    const onAccounts = (a: unknown) => setAddress(((a as string[])[0] as string | undefined) ?? null);
    const onChain = (c: unknown) => setChainId(BigInt(c as string));
    provider.on("accountsChanged", onAccounts);
    provider.on("chainChanged", onChain);
    return () => {
      provider.removeListener?.("accountsChanged", onAccounts);
      provider.removeListener?.("chainChanged", onChain);
    };
  }, [provider]);

  const connect = useCallback(async (rdns: string): Promise<Connected | null> => {
    setConnecting(true);
    setError(null);
    try {
      const picked = await providerFor(rdns);
      if (!picked) throw new Error("That wallet is no longer available. Reload the page and try again.");
      const accts = (await picked.provider.request({ method: "eth_requestAccounts" })) as string[];
      if (!accts[0]) throw new Error("No account selected in the wallet.");
      let onArb = true;
      try {
        await toArbSepolia(picked.provider, picked.name);
      } catch (e) {
        onArb = false;
        setError(errText(e));
      }
      setChainId(BigInt((await picked.provider.request({ method: "eth_chainId" })) as string));
      setProvider(picked.provider);
      setName(picked.name);
      setAddress(accts[0]);
      localStorage.setItem(KEY, picked.rdns);
      return onArb ? "arbitrum" : "other-network";
    } catch (e) {
      setError(errText(e));
      return null;
    } finally {
      setConnecting(false);
    }
  }, []);

  const finishChoosing = useCallback((r: Connected | null) => {
    setChoosing(false);
    chosen.current?.(r);
    chosen.current = null;
  }, []);
  const closeChooser = useCallback(() => finishChoosing(null), [finishChoosing]);

  /** Opens the wallet list. Resolves once a wallet is connected, or with null when the list is closed. */
  const choose = useCallback(async () => {
    setError(null);
    setWallets(await detectWallets());
    chosen.current?.(null);
    return new Promise<Connected | null>((resolve) => {
      chosen.current = resolve;
      setChoosing(true);
    });
  }, []);

  /** Connects the wallet picked in the list; on failure the list stays open and shows why. */
  const pick = useCallback(
    async (rdns: string) => {
      const r = await connect(rdns);
      if (r) finishChoosing(r);
    },
    [connect, finishChoosing],
  );

  const switchNetwork = useCallback(async () => {
    if (!provider) return;
    setError(null);
    try {
      await toArbSepolia(provider, label);
    } catch (e) {
      setError(errText(e));
    }
  }, [provider, label]);

  const disconnect = useCallback(() => {
    localStorage.removeItem(KEY);
    provider?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }).catch(() => {});
    setAddress(null);
    setProvider(null);
    setName(null);
  }, [provider]);

  /** Create this Ethereum address's Stellar account (no wallet prompt: the factory is permissionless). */
  const createStellarAccount = useCallback(async () => {
    if (!address) throw new Error("Connect your Ethereum wallet first.");
    setError(null);
    try {
      const a = await createEvmAccount(address, setCreatingAccount);
      setStellarAccount(a);
      setStellarDeployed(true);
      return a;
    } catch (e) {
      setError(errText(e));
      throw e;
    } finally {
      setCreatingAccount(null);
    }
  }, [address]);

  /** EIP-712 signature (eth_signTypedData_v4) authorising one action of the Stellar account. Works on any network. */
  const signTypedData = useCallback(
    async (typedDataJson: string) => {
      if (!provider || !address) throw new Error("Connect your Ethereum wallet first.");
      try {
        return (await provider.request({ method: "eth_signTypedData_v4", params: [address, typedDataJson] })) as string;
      } catch (e) {
        throw new Error(errText(e));
      }
    },
    [provider, address],
  );

  /** A signer on Arbitrum Sepolia, switching the wallet's network first if needed. */
  const signer = useCallback(async () => {
    if (!provider || !address) throw new Error("Connect an EVM wallet first.");
    const bp = new BrowserProvider(provider);
    if ((await bp.getNetwork()).chainId !== ARB_SEPOLIA.chainId) await toArbSepolia(provider, label);
    return new BrowserProvider(provider).getSigner(address);
  }, [provider, address, label]);

  return {
    wallets,
    choosing,
    choose,
    pick,
    closeChooser,
    name,
    /** The connected wallet's name, or "Ethereum wallet". */
    label,
    address,
    chainId,
    onArbSepolia: chainId === ARB_SEPOLIA.chainId,
    connecting,
    error,
    switchNetwork,
    disconnect,
    signer,
    stellarAccount,
    stellarDeployed,
    creatingAccount,
    createStellarAccount,
    signTypedData,
  };
}

type EvmWallet = ReturnType<typeof useEvmWalletState>;
const EvmCtx = createContext<EvmWallet | null>(null);

/** One Ethereum wallet connection shared by the nav and every page. */
export function EvmWalletProvider({ children }: { children: ReactNode }) {
  const v = useEvmWalletState();
  return <EvmCtx.Provider value={v}>{children}</EvmCtx.Provider>;
}

export function useEvmWallet(): EvmWallet {
  const c = useContext(EvmCtx);
  if (!c) throw new Error("EvmWalletProvider missing");
  return c;
}

const ERC20_BAL = ["function balanceOf(address) view returns (uint256)"];
/** ETH and TESTUSD balances on Arbitrum Sepolia, read through the public RPC. */
export async function evmBalances(address: string, testusd?: string) {
  const [eth, usd] = await Promise.all([
    arbRead.getBalance(address),
    testusd ? (new Contract(testusd, ERC20_BAL, arbRead).balanceOf(address) as Promise<bigint>) : Promise.resolve(0n),
  ]);
  return { eth, usd };
}

/** Asks this app's server-side Arbitrum Sepolia faucet for 2,000 test TESTUSD. */
export async function requestArbTestUsd(address: string): Promise<{ hash: string; amount: string }> {
  const r = await fetch("/api/evm-faucet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
  const j = (await r.json().catch(() => ({}))) as { hash?: string; amount?: string; error?: string };
  if (!r.ok || !j.hash) throw new Error(j.error ?? `Faucet error ${r.status}`);
  return { hash: j.hash, amount: j.amount ?? "" };
}
