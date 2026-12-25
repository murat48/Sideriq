"use client";
/**
 * First-run helpers: fund a testnet account with friendbot, add the TESTUSD,
 * TGOLD, TSILVER, TEUR and TBOND trustlines (one wallet signature), and read what the
 * account still needs. TESTNET ONLY: test tokens, no value.
 */
import { Asset, BASE_FEE, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { D, PASSPHRASE } from "./config";
import { server, type Signer } from "./stellar";

const HORIZON = "https://horizon-testnet.stellar.org";

const assetOf = (code: string) => {
  const [c, issuer] = code.split(":");
  return new Asset(c, issuer);
};
/** Every test asset the app uses, by code. Only deployed ones are listed. */
export const TEST_ASSETS = [D.testusd_asset, D.tgold_asset, D.tsilver_asset, D.teur_asset, D.tbond_asset].filter(Boolean).map(assetOf);
/** Not part of the setup: its trustline is added when somebody first buys it. */
const ON_DEMAND = [D.tgoldsim_asset].filter(Boolean).map(assetOf);

export interface AccountStatus {
  exists: boolean;
  xlm: number;
  /** trustline present, by asset code (TESTUSD, TGOLD, TSILVER, TEUR, TBOND) */
  trust: Record<string, boolean>;
  testusd: number;
  tgold: number;
}

export async function accountStatus(address: string): Promise<AccountStatus> {
  const r = await fetch(`${HORIZON}/accounts/${address}`);
  if (r.status === 404) return { exists: false, xlm: 0, trust: Object.fromEntries(TEST_ASSETS.map((x) => [x.getCode(), false])), testusd: 0, tgold: 0 };
  if (!r.ok) throw new Error(`Horizon ${r.status}`);
  const a = (await r.json()) as { balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[] };
  const line = (asset: Asset) => a.balances.find((b) => b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer());
  const [usd, gold] = TEST_ASSETS.slice(0, 2).map(line);
  return {
    exists: true,
    xlm: Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0),
    trust: Object.fromEntries([...TEST_ASSETS, ...ON_DEMAND].map((x) => [x.getCode(), !!line(x)])),
    testusd: Number(usd?.balance ?? 0),
    tgold: Number(gold?.balance ?? 0),
  };
}

/** Testnet friendbot: creates and funds the account with test XLM. */
export async function friendbot(address: string) {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
  if (!r.ok && r.status !== 400) throw new Error(`Friendbot failed (${r.status})`);
}

/** Adds whichever test-asset trustlines are missing, in one transaction. */
export async function addTrustlines(address: string, sign: Signer, missing: Asset[], onStatus: (s: string) => void = () => {}) {
  const acct = await server.getAccount(address);
  let b = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE });
  for (const asset of missing) b = b.addOperation(Operation.changeTrust({ asset }));
  const tx = b.setTimeout(180).build();
  onStatus("Waiting for wallet signature…");
  const signed = TransactionBuilder.fromXDR(await sign(tx.toXDR()), PASSPHRASE);
  onStatus("Submitting…");
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") throw new Error("The network rejected the trustline transaction.");
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const g = await server.getTransaction(sent.hash);
    if (g.status === "SUCCESS") return { hash: sent.hash };
    if (g.status === "FAILED") throw new Error(`Transaction ${sent.hash} failed`);
  }
  throw new Error(`Timed out waiting for ${sent.hash}`);
}

/** Asks this app's server-side test faucet for TESTUSD (configured with a server-only key). */
export async function requestTestUsd(address: string): Promise<{ hash: string; amount: string }> {
  const r = await fetch("/api/faucet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
  const j = (await r.json().catch(() => ({}))) as { hash?: string; amount?: string; error?: string };
  if (!r.ok || !j.hash) throw new Error(j.error ?? `Faucet error ${r.status}`);
  return { hash: j.hash, amount: j.amount ?? "" };
}

/** Test assets this account cannot hold yet. */
export const missingTrust = (s: AccountStatus | null | undefined, all = false) => [...TEST_ASSETS, ...(all ? ON_DEMAND : [])].filter((a) => !s?.trust[a.getCode()]);
