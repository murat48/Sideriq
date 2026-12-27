// `npm run demo`: the web app plus the always-on cross-chain keeper, so an
// order sent from MetaMask is executed and ACKed with nobody running anything,
// and the price relay for gold, silver and the bond token (public market prices posted on
// chain by the SIDERIQ operator key: market data, single operator; see README "Prices").
// Also runs the quote bot that keeps the demo writer's offers priced, and the order bot
// that executes stop-loss and limit orders, makes the buys of auto-buy plans, executes switch orders, and settles and
// pays expired options. The pool keeper moves the test pools to the market price, as arbitrage
// does on a live market; without it the price guards would refuse to buy.
// It also keeps the contracts' storage lifetime (TTL) two days above the point where they
// would renew it themselves, which blocks swaps while testnet rent is high.
// Ctrl-C stops everything. A bot whose key is not in this computer's Stellar CLI keystore is not
// started. On a fresh clone that is all of them: the web app then uses the prices and offers that
// the SIDERIQ team's bots put on chain.
import { spawn, spawnSync } from "node:child_process";

const kids = [];
const missing = [];
/** Starts a bot if its key is here. Only the public address is read. */
function bot(name, key, script) {
  if (spawnSync("stellar", ["keys", "address", key], { stdio: "ignore" }).status !== 0) return void missing.push(name);
  run(name, process.execPath, ["--experimental-strip-types", `scripts/ts/${script}.ts`], { essential: false });
}
function run(name, cmd, args, { essential }) {
  const p = spawn(cmd, args, { stdio: "inherit" });
  kids.push(p);
  p.on("exit", (code, sig) => {
    if (essential) {
      stop();
      process.exit(code ?? (sig ? 1 : 0));
    } else if (code) {
      console.error(
        name === "keeper"
          ? `\n[demo] keeper stopped (exit ${code}). The web app keeps running; cross-chain orders will wait at "Funded" until it runs again (npm run keeper:watch).\n`
          : name === "quote bot"
            ? `\n[demo] quote bot stopped (exit ${code}). Existing offers stay open but are not repriced (npm run quotes).\n`
          : name === "order bot"
            ? `\n[demo] order bot stopped (exit ${code}). Auto-buy plans, switch orders, stop-loss and limit orders, and the results of expired options, wait until it runs again (npm run orders; needs the sideriq-orders identity, see docs/DEMO_RUNBOOK.md).\n`
          : name === "pool keeper"
            ? `\n[demo] pool keeper stopped (exit ${code}). When the market moves away from the test pools, purchases are refused until it runs again (npm run pools; needs the sideriq-pools identity, see scripts/deploy-auto-buy.sh).\n`
          : name === "demo gold"
            ? `\n[demo] the simulated price stopped (exit ${code}). Demo gold cannot be traded until it runs again (npm run sim; needs the sideriq-sim identity, see scripts/add-demo-gold.sh). Real products are not affected.\n`
          : `\n[demo] ${name} stopped (exit ${code}). Gold, silver and bond prices go stale after 15 minutes, and trading and guarantees wait, until it runs again (npm run relay).\n`,
      );
    }
  });
}
function stop() {
  stopping = true;
  clearTimeout(ttlTimer);
  for (const p of kids) if (p.exitCode === null) p.kill("SIGTERM");
}
process.on("SIGINT", () => (stop(), process.exit(0)));
process.on("SIGTERM", () => (stop(), process.exit(0)));

bot("keeper", process.env.KEEPER ?? "sideriq-keeper", "crosschain-watch");
// Testnet contracts cannot read mainnet prices: the relay posts them every 5 minutes.
bot("price relay", process.env.RELAY_ADMIN ?? "sideriq-deployer", "price-relay");
// The demo writer's offers: priced from volatility, replaced when they go stale or sell out.
bot("quote bot", process.env.WRITER ?? "sideriq-writer", "quote-bot");
// Stop-loss and limit orders created on Stellar: executed when their price is reached.
bot("order bot", process.env.ORDER_BOT ?? "sideriq-orders", "order-bot");
// "Demo gold": a FIXTURE product with a simulated price, to show a whole plan in minutes.
bot("demo gold", process.env.SIM_KEY ?? "sideriq-sim", "sim-price");
bot("pool keeper", process.env.POOL_KEEPER ?? "sideriq-pools", "rebalance-pool");
if (missing.length)
  console.log(`[demo] not started, no key on this computer: ${missing.join(", ")}.\n[demo] The app works without them while the SIDERIQ team's bots are running: see "Try it" in README.md.`);
// Contract lifetimes: checked now and every 6 hours (after a failure, again in 15 minutes).
let ttlTimer;
let stopping = false;
function keepTtl() {
  const p = spawn(process.execPath, ["--experimental-strip-types", "scripts/ts/contract-ttl.ts", "--days", "2", "--quiet"], { stdio: "inherit" });
  kids.push(p);
  p.on("exit", (code) => {
    kids.splice(kids.indexOf(p), 1);
    if (stopping) return;
    if (code) console.error(`\n[demo] could not extend the contracts' lifetime (exit ${code}); trying again in 15 minutes. By hand: npm run ttl -- --days 2\n`);
    ttlTimer = setTimeout(keepTtl, code ? 15 * 60_000 : 6 * 3600_000);
  });
}
keepTtl();
// The built app by default: development mode covers the page with any console error, including
// ones thrown by the visitor's browser extensions. `npm run demo:dev` runs development mode.
if (process.argv[2] === "dev") run("web", "npm", ["-w", "@sideriq/web", "run", "dev"], { essential: true });
else {
  console.log("[demo] building the web app (about 20 seconds)…");
  const b = spawn("npm", ["-w", "@sideriq/web", "run", "build"], { stdio: ["ignore", "ignore", "inherit"] });
  kids.push(b);
  b.on("exit", (code) => {
    if (stopping) return;
    if (code) {
      console.error("\n[demo] the web app did not build. See why: npm -w @sideriq/web run build\n");
      stop();
      process.exit(code);
    }
    run("web", "npm", ["-w", "@sideriq/web", "run", "start"], { essential: true });
  });
}
