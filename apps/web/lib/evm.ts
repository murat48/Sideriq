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
import { useCallback, useEffect, useState } from "react";
import { BrowserProvider, Contract, JsonRpcProvider, type Eip1193Provider } from "ethers";

export const ARB_SEPOLIA = {
  chainId: 421614n,
  hex: "0x66eee",
  name: "Arbitrum Sepolia",
  rpc: "https://sepolia-rollup.arbitrum.io/rpc",
  explorer: "https://sepolia.arbiscan.io",
  faucets: "https://docs.arbitrum.io/for-devs/dev-tools-and-resources/chain-info#faucets",
};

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

/** MetaMask if announced, otherwise any announced EVM wallet, otherwise window.ethereum. */
async function pickProvider(): Promise<{ provider: Eip1193; name: string } | null> {
  discover();
  await new Promise((r) => setTimeout(r, 200));
  const mm = announced.get("io.metamask") ?? announced.get("io.metamask.flask");
  if (mm) return { provider: mm.provider, name: mm.info.name };
  const any = [...announced.values()][0];
  if (any) return { provider: any.provider, name: any.info.name };
  if (window.ethereum) return { provider: window.ethereum as Eip1193, name: "Browser wallet" };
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

const errText = (e: unknown) => {
  const x = e as { code?: number | string; shortMessage?: string; message?: string };
  if (x?.code === 4001 || x?.code === "ACTION_REJECTED") return "Request rejected in the wallet.";
  if (x?.code === -32002) return "A request is already open in MetaMask: open the extension to continue.";
  return x?.shortMessage ?? x?.message ?? String(e);
};

const KEY = "sideriq.evm.connected";

export function useEvmWallet() {
  const [provider, setProvider] = useState<Eip1193 | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<bigint | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<boolean | null>(null);

  // Detect wallets and silently restore a previous connection (eth_accounts never prompts).
  useEffect(() => {
    let alive = true;
    (async () => {
      const picked = await pickProvider();
      if (!alive) return;
      setInstalled(!!picked);
      if (!picked || localStorage.getItem(KEY) !== "1") return;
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

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      const picked = await pickProvider();
      if (!picked) throw new Error("MetaMask not found. Install it from metamask.io, then reload this page.");
      const accts = (await picked.provider.request({ method: "eth_requestAccounts" })) as string[];
      if (!accts[0]) throw new Error("No account selected in the wallet.");
      await ensureArbSepolia(picked.provider);
      setProvider(picked.provider);
      setName(picked.name);
      setAddress(accts[0]);
      setChainId(BigInt((await picked.provider.request({ method: "eth_chainId" })) as string));
      localStorage.setItem(KEY, "1");
    } catch (e) {
      setError(errText(e));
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

  /** A signer on Arbitrum Sepolia, switching the wallet's network first if needed. */
  const signer = useCallback(async () => {
    if (!provider || !address) throw new Error("Connect MetaMask first.");
    const bp = new BrowserProvider(provider);
    if ((await bp.getNetwork()).chainId !== ARB_SEPOLIA.chainId) await ensureArbSepolia(provider);
    return new BrowserProvider(provider).getSigner(address);
  }, [provider, address]);

  return {
    installed,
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
  };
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
