// `npm run demo`: the web app plus the always-on cross-chain keeper, so an
// order sent from MetaMask is executed and ACKed with nobody running anything,
// and the price relay for TSILVER (gold-api.com XAG/USD posted on chain by the
// SIDERIQ operator key: market data, single operator; see README).
// Also runs the quote bot that keeps the demo writer's offers priced.
// Ctrl-C stops everything. If the keeper cannot start (no `sideriq-keeper` identity
// in the Stellar CLI keystore), the web app keeps running and a note is shown.
import { spawn } from "node:child_process";

const kids = [];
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
          : `\n[demo] ${name} stopped (exit ${code}). TSILVER prices go stale after 15 minutes until it runs again (npm run relay:silver).\n`,
      );
    }
  });
}
function stop() {
  for (const p of kids) if (p.exitCode === null) p.kill("SIGTERM");
}
process.on("SIGINT", () => (stop(), process.exit(0)));
process.on("SIGTERM", () => (stop(), process.exit(0)));

run("keeper", process.execPath, ["--experimental-strip-types", "scripts/ts/crosschain-watch.ts"], { essential: false });
// TSILVER has no on-chain testnet feed: the relay posts gold-api.com XAG/USD every 5 minutes.
run("silver price relay", process.execPath, ["--experimental-strip-types", "scripts/ts/price-relay.ts"], { essential: false });
// The demo writer's offers: priced from volatility, replaced when they go stale or sell out.
run("quote bot", process.execPath, ["--experimental-strip-types", "scripts/ts/quote-bot.ts"], { essential: false });
run("web", "npm", ["-w", "@sideriq/web", "run", process.argv[2] === "start" ? "start" : "dev"], { essential: true });
