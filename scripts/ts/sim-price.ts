/**
 * FIXTURE price for "Demo gold" (TGOLDSIM), TESTNET ONLY. Not market data.
 *
 * Real gold rarely moves 5% in a day, so a plan's sale cannot be shown live with it. This script posts a
 * computed price, a wave of +/-8% around 3,600 every 10 minutes, to the product's own FIXTURE oracle every
 * 30 seconds and moves the product's own TEST pool to it. Real-price products never use this oracle or pool.
 * The wave depends only on the clock, so everybody can check it and a restart does not make it jump.
 *
 *   npm run sim [-- --once] [-- --price-only]      (also started by `npm run demo`)
 */
import { rpc } from "@stellar/stellar-sdk";
import { cliKeypair, deployments, enumVal, i128, sendAndWait, sym, u64 } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";
import { movePool } from "./pool.ts";

const BASE = 3_600, SWING = 0.08, PERIOD = 600, STEP = 30;
const d = deployments();
const once = process.argv.includes("--once"), priceOnly = process.argv.includes("--price-only");
const k = new Keeper(cliKeypair(process.env.SIM_KEY ?? "sideriq-sim"), () => {});
const log = (m: string) => console.log(`[demo gold ${new Date().toISOString().slice(11, 19)}] ${m}`);
const priceAt = (t: number) => BASE * (1 + SWING * Math.sin((2 * Math.PI * t) / PERIOD));

let last = 0;
async function tick() {
  // the ledger clock trails ours by a few seconds, and the oracle refuses a time in the future
  const t = Math.floor((Date.now() / 1000 - 7) / STEP) * STEP;
  if (t <= last) return;
  const price = priceAt(t);
  const s = await k.sim(d.fixture_oracle_sim, "set_price", [enumVal("Other", sym("XAUSIM")), i128(BigInt(Math.round(price * 1e6)) * 10n ** 8n), u64(t)]);
  const tx = rpc.assembleTransaction(s.tx, s.s as rpc.Api.SimulateTransactionSuccessResponse).build();
  tx.sign(k.kp);
  await sendAndWait(tx);
  last = t;
  if (!priceOnly) await movePool(k, "soroswap_adapter", "TGOLDSIM", price, 0.002, log);
  if (once || t % 300 === 0) log(`simulated price ${price.toFixed(2)} (FIXTURE)`);
}
for (;;) {
  const ok = await tick().then(() => true, (e) => (log(`${(e as Error).message.slice(0, 200)}; retrying`), false));
  if (once) process.exit(ok ? 0 : 1);
  const now = Date.now() / 1000;
  await new Promise((r) => setTimeout(r, ok ? (Math.floor((now - 7) / STEP) * STEP + STEP + 7.5 - now) * 1000 : 3000));
}
