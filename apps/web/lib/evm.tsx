"use client";
/**
 * EVM wallet connection for the cross-chain page (Arbitrum Sepolia).
 *
 * Wallets are discovered with EIP-6963, so MetaMask is used even when another
 * extension (e.g. a Bitcoin/Stacks wallet) also injects `window.ethereum`;
 * `window.ethereum` is only the fallback. Connecting switches the wallet to
 * Arbitrum Sepolia and adds the network first if the wallet does not know it.
 * Reads (balances, intent status) use a public RPC, so they work whatever
 * network the wallet is on.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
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

export const METAMASK_RDNS = ["io.metamask", "io.metamask.flask"];
export interface DetectedWallet {
  rdns: string;
  name: string;
}

/** EVM wallets that announced themselves through EIP-6963. */
async function detectWallets(): Promise<DetectedWallet[]> {
  discover();
  await new Promise((r) => setTimeout(r, 300));
  return [...announced.values()].map((a) => ({ rdns: a.info.rdns, name: a.info.name }));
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
  const eth = window.ethereum as (Eip1193 & { isMetaMask?: boolean; isRabby?: boolean }) | undefined;
  if (rdns === "io.metamask" && announced.size === 0 && eth?.isMetaMask && !eth.isRabby) return { provider: eth, name: "MetaMask", rdns };
  return null;
}

async function ensureArbSepolia(p: Eip1193) {
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ARB_SEPOLIA.hex }] });
  } catch (e) {
    const code = (e as { code?: number; data?: { originalError?: { code?: number } } }).code ?? (e as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    if (code !== 4902) throw e;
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

function useEvmWalletState() {
  const [provider, setProvider] = useState<Eip1193 | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<bigint | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<boolean | null>(null);
  /** Other EVM wallets found in the browser, offered when MetaMask is missing. */
  const [others, setOthers] = useState<DetectedWallet[]>([]);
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
      setInstalled(found.some((x) => METAMASK_RDNS.includes(x.rdns)) || !!(await providerFor("io.metamask")));
      setOthers(found.filter((x) => !METAMASK_RDNS.includes(x.rdns)));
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

  /** Connects MetaMask by default, or the wallet with the given EIP-6963 rdns (e.g. "io.rabby"). Returns true on success. */
  const connect = useCallback(async (rdns: string = "io.metamask") => {
    setConnecting(true);
    setError(null);
    try {
      const picked = await providerFor(rdns);
      if (!picked) {
        const found = await detectWallets();
        setOthers(found.filter((x) => !METAMASK_RDNS.includes(x.rdns)));
        const names = found.map((x) => x.name).join(", ");
        throw new Error(
          rdns === "io.metamask"
            ? `MetaMask was not found in this browser${names ? ` (found: ${names})` : ""}. Install or enable MetaMask, then reload the page.`
            : "That wallet is no longer available. Reload the page and try again.",
        );
      }
      const accts = (await picked.provider.request({ method: "eth_requestAccounts" })) as string[];
      if (!accts[0]) throw new Error("No account selected in the wallet.");
      await ensureArbSepolia(picked.provider);
      setProvider(picked.provider);
      setName(picked.name);
      setAddress(accts[0]);
      setChainId(BigInt((await picked.provider.request({ method: "eth_chainId" })) as string));
      localStorage.setItem(KEY, picked.rdns);
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    } finally {
      setConnecting(false);
    }
  }, []);

  const switchNetwork = useCallback(async () => {
    if (!provider) return;
    setError(null);
    try {
      await ensureArbSepolia(provider);
    } catch (e) {
      setError(errText(e));
    }
  }, [provider]);

  const disconnect = useCallback(() => {
    localStorage.removeItem(KEY);
    provider?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }).catch(() => {});
    setAddress(null);
    setProvider(null);
    setName(null);
  }, [provider]);

  /** Create this MetaMask account's Stellar account (no MetaMask prompt: the factory is permissionless). */
  const createStellarAccount = useCallback(async () => {
    if (!address) throw new Error("Connect MetaMask first.");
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
      if (!provider || !address) throw new Error("Connect MetaMask first.");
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
    if ((await bp.getNetwork()).chainId !== ARB_SEPOLIA.chainId) await ensureArbSepolia(provider);
    return new BrowserProvider(provider).getSigner(address);
  }, [provider, address]);

  return {
    installed,
    others,
    name,
    address,
    chainId,
    onArbSepolia: chainId === ARB_SEPOLIA.chainId,
    connecting,
    error,
    connect,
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

/** One MetaMask connection shared by the nav and every page. */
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
