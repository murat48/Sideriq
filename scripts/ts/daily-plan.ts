/**
 * Starts a real daily plan on testnet with the `sideriq-user` identity: a purchase every 24 hours at the relayed
 * market price, no price floor, sold at the target and turned into the bond token. The order bot does the rest.
 *
 *   node --experimental-strip-types scripts/ts/daily-plan.ts [--days 7] [--target-bps 500] [--status <plan id>]
 */
import { planTerms } from "../../packages/sdk/src/plan.ts";
import { addr, cliKeypair, deployments, evidence, explorer, sym, u64 } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";
import { termsVal } from "./plans.ts";
import { xdr } from "@stellar/stellar-sdk";

const arg = (n: string, f: string) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : f);
const d = deployments();
const k = new Keeper(cliKeypair("sideriq-user"), () => {});
const status = arg("status", "");
if (status) {
  const runs = (await k.sim(d.auto_buy, "runs", [u64(BigInt(status)), xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(50)])).value as Record<string, bigint>[];
  for (const r of runs) console.log(new Date(Number(r.at) * 1000).toISOString(), `${Number(r.spent) / 1e7} TESTUSD -> ${Number(r.received) / 1e7} TGOLD, switch order #${r.order}`);
  process.exit(0);
}
const days = Number(arg("days", "7")), target = Number(arg("target-bps", "500"));
const t = planTerms({ instrument: "TGOLD", level: null, daily: 500_000_000n, runs: days, takeProfitBps: target, thenBuy: "TBOND" });
const made = await k.send(d.auto_buy, "create", [addr(k.kp.publicKey()), sym("TGOLD"), termsVal(t)]);
evidence({ key: "daily_plan", summary: `Plan #${made.value}: 50 TESTUSD of TGOLD every 24 hours for ${days} days, no price floor, sold at +${target / 100}% and turned into TBOND. Started once by the user; the order bot makes the purchases`, plan: String(made.value), create_tx: made.hash });
console.log(`plan #${made.value} -> ${explorer(made.hash)}`);
