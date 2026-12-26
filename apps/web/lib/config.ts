import deployments from "../../../deployments/testnet.json";

export const NETWORK = "testnet" as const;
export const RPC_URL = process.env.NEXT_PUBLIC_STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const PASSPHRASE = process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015";
export const EXPLORER = "https://stellar.expert/explorer/testnet";

/** Contract addresses written by scripts/deploy-testnet.sh. Public data only. */
export const D = deployments as Record<string, string>;

export const SMART_ACCOUNT_WASM_HASH = "79ddf3d65f1cdc9f793d0182a76bd077e2319cf1594f03a412484e2097f8b86b";

export const LZ = {
  stellar: { eid: 40600, endpoint: D.lz_endpoint, gateway: D.gateway },
  arbitrumSepolia: { eid: 40231, endpoint: "0x6EDCE65403992e310A62460808c4b910D972f10f" },
};

export const TOKENS: Record<string, { symbol: string; decimals: number; label: string }> = {
  [D.testusd]: { symbol: "TESTUSD", decimals: 7, label: "Test dollars that stand in for USDT0 (not USDT0, no value)" },
  [D.tgold]: { symbol: "TGOLD", decimals: 7, label: "Test gold token, 1 unit = 1 oz reference (no backing)" },
  ...(D.tsilver ? { [D.tsilver]: { symbol: "TSILVER", decimals: 7, label: "Test silver token, 1 unit = 1 oz reference (no backing)" } } : {}),
  ...(D.tbond ? { [D.tbond]: { symbol: "TBOND", decimals: 7, label: "Test token that follows the price of USTRY, a US Treasury token (not a bond, pays nothing)" } } : {}),
  ...(D.tgoldsim ? { [D.tgoldsim]: { symbol: "TGOLDSIM", decimals: 7, label: "FIXTURE: demo gold with a simulated price, not market data" } } : {}),
  ...(D.teur ? { [D.teur]: { symbol: "TEUR", decimals: 7, label: "Test euro money-market fund stand-in, 1 unit = 1 EUR reference (not a fund share)" } } : {}),
};

/** Spot venues the order engine allowlists, in display order. Only deployed ones are listed. */
export const VENUES = (
  [
    { key: "soroswap_adapter", name: "Soroswap", note: "public Soroswap testnet router; pool seeded with TEST tokens" },
    { key: "aquarius_adapter", name: "Aquarius", note: "public Aquarius testnet router; pool seeded with TEST tokens" },
    { key: "test_amm", name: "TEST AMM", note: "SIDERIQ constant-product test pool" },
  ] as const
)
  .filter((v) => !!D[v.key])
  .map((v) => ({ ...v, adapter: D[v.key] }));

export const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
export const contractUrl = (c: string) => `${EXPLORER}/contract/${c}`;
export const accountUrl = (a: string) => (a.startsWith("C") ? contractUrl(a) : `${EXPLORER}/account/${a}`);
