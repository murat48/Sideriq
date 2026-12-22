/**
 * TESTNET ONLY. Sets up the Arbitrum Sepolia TESTUSD faucet used by the web
 * app's /api/evm-faucet route:
 *
 *   1. creates a dedicated EVM faucet wallet (.secrets/evm-faucet.json, 0600),
 *      once; reruns reuse it;
 *   2. sends it FAUCET_ETH (default 0.003) Arbitrum Sepolia ETH for gas from
 *      the deployer (EVM_DEPLOYER_KEY from the environment);
 *   3. bridges FAUCET_TESTUSD (default 50000) TESTUSD from the Stellar
 *      identity FAUCET_STELLAR_SOURCE (default sideriq-deployer) through the
 *      LayerZero OFT (scripts/ts/oft-bridge.ts);
 *   4. writes EVM_FAUCET_KEY to apps/web/.env.local (gitignored, 0600).
 *
 * Keys are never printed. TEST TOKENS, NO VALUE.
 *
 *   EVM_DEPLOYER_KEY=0x… node --experimental-strip-types scripts/ts/setup-evm-faucet.ts
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { JsonRpcProvider, Wallet, formatEther, parseEther } from "ethers";
import { ROOT, evidence, secretsDir } from "./lib.ts";

const RPC = "https://sepolia-rollup.arbitrum.io/rpc";
const ETH = process.env.FAUCET_ETH ?? "0.003";
const TESTUSD = process.env.FAUCET_TESTUSD ?? "50000";
const SOURCE = process.env.FAUCET_STELLAR_SOURCE ?? "sideriq-deployer";

const provider = new JsonRpcProvider(RPC, 421614, { staticNetwork: true });

// 1. faucet wallet
const file = join(secretsDir(), "evm-faucet.json");
if (!existsSync(file)) {
  const w = Wallet.createRandom();
  writeFileSync(file, JSON.stringify({ address: w.address, privateKey: w.privateKey }, null, 2) + "\n", { mode: 0o600 });
  console.log("• created faucet wallet", w.address);
}
const faucet = JSON.parse(readFileSync(file, "utf8")) as { address: string; privateKey: string };
console.log("• faucet wallet", faucet.address);

// 2. gas
const depKey = process.env.EVM_DEPLOYER_KEY;
if (!depKey) throw new Error("set EVM_DEPLOYER_KEY (testnet deployer) in the environment");
const deployer = new Wallet(depKey, provider);
const have = await provider.getBalance(faucet.address);
let ethTx: string | null = null;
if (have < parseEther(ETH)) {
  const tx = await deployer.sendTransaction({ to: faucet.address, value: parseEther(ETH) - have });
  await tx.wait();
  ethTx = tx.hash;
  console.log("• ETH for gas", tx.hash);
}
console.log("  faucet ETH", formatEther(await provider.getBalance(faucet.address)));

// 3. TESTUSD via the LayerZero OFT (Stellar lock -> Arbitrum mint)
console.log(`• bridging ${TESTUSD} TESTUSD from Stellar (${SOURCE})`);
execFileSync("node", ["--experimental-strip-types", join(ROOT, "scripts/ts/oft-bridge.ts"), faucet.address, TESTUSD, SOURCE], { stdio: "inherit" });

// 4. server-only env for the web app
const env = join(ROOT, "apps/web/.env.local");
const lines = existsSync(env) ? readFileSync(env, "utf8").split("\n").filter((l) => l && !l.startsWith("EVM_FAUCET_KEY=")) : [];
lines.push(`EVM_FAUCET_KEY=${faucet.privateKey}`);
writeFileSync(env, lines.join("\n") + "\n", { mode: 0o600 });
chmodSync(env, 0o600);
console.log("• EVM_FAUCET_KEY written to apps/web/.env.local (not printed). Restart the web app.");

evidence({ kind: "evm_faucet_setup", faucet: faucet.address, eth_tx: ethTx, testusd_bridged: TESTUSD, stellar_source: SOURCE });
