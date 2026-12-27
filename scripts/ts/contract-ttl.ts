/**
 * Shows how long each SIDERIQ contract (instance + code) stays live on testnet,
 * and extends the ones that need it.
 *
 * Why: the contracts renew their own TTL on use once it drops below a threshold.
 * When testnet rent is high (2026-12-22: ~15 XLM per 1,000 ledgers for one small
 * wasm), that renewal costs thousands of XLM, over the uint32 fee limit of a
 * transaction, so every call fails. Extending in small steps before the
 * threshold is reached avoids it. Anyone can pay: a throwaway friendbot account
 * does, never a project key.
 *
 *   node --experimental-strip-types scripts/ts/contract-ttl.ts             # report
 *   node --experimental-strip-types scripts/ts/contract-ttl.ts --days 2    # keep every contract above its threshold for 2 days
 *   ... --quiet   # print only what is below the threshold or extended (used by `npm run demo`)
 */
import { Account, Contract, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, rpc, type xdr } from "@stellar/stellar-sdk";
import { NET, PASSPHRASE, deployments, retryRead, sendAndWait, server } from "./lib.ts";

if (NET !== "testnet") throw new Error("testnet only");
const d = deployments();
const THRESHOLD = 100_000; // contracts renew below this many ledgers
const DAY = 17_280; // ledgers at 5 s
const MAX_FEE = 300e7; // stroops per transaction (hard limit: 429 XLM)
const i = process.argv.indexOf("--days");
const days = i > 0 ? Number(process.argv[i + 1]) : 0;
const quiet = process.argv.includes("--quiet");
const NAMES = ["registry", "options_market", "order_engine", "auto_buy", "auto_buy_v1", "auto_buy_v2", "auto_buy_v3", "auto_switch", "gain_share", "gain_share_v1", "gain_share_v2", "auto_switch_v1", "auto_switch_v2", "soroswap_adapter", "aquarius_adapter", "test_amm", "relay_oracle_xag", "relay_oracle_xau_reflector", "relay_oracle_xau_goldapi", "relay_oracle_ustry", "gateway", "testusd_oft", "evm_account_factory", "smart_account_demo", "fixture_oracle_sim", "tgoldsim", "testusd", "tgold", "tsilver", "teur", "tbond"];

const payer = Keypair.random();
let funded = false;
const latest = (await retryRead(() => server.getLatestLedger())).sequence;
const id = (k: xdr.LedgerKey) => k.toXDR("base64");

const items: { name: string; key: xdr.LedgerKey }[] = [];
for (const n of NAMES.filter((n) => d[n])) {
  const inst = new Contract(d[n]).getFootprint();
  items.push({ name: `${n} instance`, key: inst });
  const e = await retryRead(() => server.getLedgerEntries(inst));
  const m = JSON.stringify(e.entries[0]?.val, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v)).match(/"wasm":"([0-9a-f]{64})"/);
  if (m) items.push({ name: `${n} code`, key: codeKey(m[1]) });
}
function codeKey(hash: string): xdr.LedgerKey {
  const raw = Buffer.concat([Buffer.from([0, 0, 0, 7]), Buffer.from(hash, "hex")]); // LedgerKey::CONTRACT_CODE
  const K = new Contract(d.registry).getFootprint().constructor as unknown as { fromXDR(b: Buffer): xdr.LedgerKey };
  return K.fromXDR(raw);
}

async function left(k: xdr.LedgerKey) {
  const e = await retryRead(() => server.getLedgerEntries(k));
  return (e.entries[0]?.liveUntilLedgerSeq ?? latest) - latest;
}
async function build(k: xdr.LedgerKey, extendTo: number) {
  const src = funded ? await retryRead(() => server.getAccount(payer.publicKey())) : new Account(payer.publicKey(), "0");
  const tx = new TransactionBuilder(src, { fee: "1000", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.extendFootprintTtl({ extendTo }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly([k]).build())
    .setTimeout(60)
    .build();
  const sim = await retryRead(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("simulation failed");
  return { tx, sim, fee: Number(sim.minResourceFee) };
}

let spent = 0;
const seen = new Set<string>();
for (const it of items) {
  if (seen.has(id(it.key))) continue;
  seen.add(id(it.key));
  let ttl = await left(it.key);
  const spare = (ttl - THRESHOLD) / DAY;
  if (!quiet || spare <= 0 || spare < days) console.log(`${quiet ? "[ttl] " : ""}${it.name.padEnd(30)} ${(ttl / DAY).toFixed(1).padStart(6)} days live, ${spare > 0 ? `renews itself in ${spare.toFixed(1)} days` : "BELOW ITS RENEWAL THRESHOLD"}`);
  const goal = THRESHOLD + Math.ceil(days * DAY);
  if (!days || ttl >= goal) continue;
  if (!funded) {
    const r = await fetch(`https://friendbot.stellar.org?addr=${payer.publicKey()}`);
    if (!r.ok) throw new Error(`friendbot HTTP ${r.status}`);
    funded = true;
  }
  while (ttl < goal) {
    let to = goal;
    let b = await build(it.key, to);
    if (b.fee > MAX_FEE) {
      to = ttl + Math.max(500, Math.floor(((goal - ttl) * MAX_FEE * 0.95) / b.fee));
      b = await build(it.key, to);
    }
    const a = rpc.assembleTransaction(b.tx, b.sim).build();
    a.sign(payer);
    await sendAndWait(a);
    spent += b.fee / 1e7;
    ttl = await left(it.key);
    console.log(`  extended to ${(ttl / DAY).toFixed(1)} days for up to ${(b.fee / 1e7).toFixed(1)} test XLM`);
  }
}
if (spent) console.log(`${quiet ? "[ttl] " : ""}about ${spent.toFixed(0)} test XLM, paid by a throwaway friendbot account`);
