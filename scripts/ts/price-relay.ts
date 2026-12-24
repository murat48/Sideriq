/**
 * SIDERIQ price relay (testnet): real market prices for contracts that cannot read them themselves.
 *
 * Testnet contracts cannot read mainnet, Reflector's testnet gold price was found frozen for a day
 * (2026-12-24), and no testnet oracle has silver or bonds. So once per resolution (300 s) this script
 * reads public sources and posts each price to its own relay_oracle contract, which records the source:
 *
 *   TGOLD    1. Reflector on Stellar MAINNET, XAU/USD    2. gold-api.com, XAU/USD
 *            The registry needs both and rejects the price when they disagree.
 *   TSILVER  gold-api.com, XAG/USD
 *   TBOND    Reflector on Stellar MAINNET, USTRY/USDC (Etherfuse's US Treasury token on the Stellar DEX)
 *
 * Mainnet is only read: unsigned simulations with a throwaway source account. The values are market
 * data, but a single operator key (sideriq-deployer) posts them, so this is not a decentralized oracle.
 * On mainnet the contracts would read Reflector directly. See README "Prices".
 *
 * Checks before posting (any failure: skip this slot, keep the last record):
 *   - the source answered for the right pair with a positive price;
 *   - the source's own time is at most RELAY_MAX_SOURCE_AGE seconds old (900);
 *   - the move from the last on-chain record is under RELAY_MAX_MOVE_BPS (500).
 *     The contract itself also rejects steps over its max_step_bps (1000).
 *
 *   node --experimental-strip-types scripts/ts/price-relay.ts [--once] [--only=<deployment key>,…]
 */
import { Account, Address, BASE_FEE, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { buildTx, cliKeypair, deployments, enumVal, invokeOp, retryRead, sendAndWait, server, sym, u64 } from "./lib.ts";

const RES = 300;
const MAX_AGE = Number(process.env.RELAY_MAX_SOURCE_AGE ?? "900");
const MAX_MOVE_BPS = Number(process.env.RELAY_MAX_MOVE_BPS ?? "500");
const once = process.argv.includes("--once");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");

const d = deployments();
const admin = cliKeypair(process.env.RELAY_ADMIN ?? "sideriq-deployer");

interface Reading { price: bigint; at: number } // 14 decimals, seconds

async function goldApi(symbol: string): Promise<Reading> {
  const r = await fetch(`https://api.gold-api.com/price/${symbol}`, { headers: { accept: "application/json", "user-agent": "price-relay" }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`source HTTP ${r.status}`);
  const j = (await r.json()) as { symbol?: string; currency?: string; price?: number; updatedAt?: string };
  if (j.symbol !== symbol || j.currency !== "USD") throw new Error(`unexpected source payload ${JSON.stringify(j).slice(0, 120)}`);
  // integer math from here: the price is a decimal from JSON, round to 6 dp first
  return { price: BigInt(Math.round(Number(j.price) * 1e6)) * 10n ** 8n, at: Math.floor(Date.parse(String(j.updatedAt)) / 1000) };
}

const MAINNET = ["https://mainnet.sorobanrpc.com", "https://soroban-rpc.mainnet.stellar.gateway.fm"].map((u) => new rpc.Server(u));
const REFLECTOR_FX = "CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC"; // 14 decimals, base USD
const REFLECTOR_DEX = "CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M"; // 14 decimals, base USDC
const USTRY = "USTRY:GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC";

/** Read-only call on mainnet; nothing is signed or sent. */
async function mainnet(contract: string, fn: string, args: xdr.ScVal[] = []): Promise<unknown> {
  let err: unknown;
  for (const s of MAINNET) {
    try {
      const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "0"), { fee: BASE_FEE, networkPassphrase: Networks.PUBLIC })
        .addOperation(invokeOp(contract, fn, args)).setTimeout(60).build();
      const sim = await s.simulateTransaction(tx);
      if (!rpc.Api.isSimulationSuccess(sim)) throw new Error((sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]);
      return scValToNative(sim.result!.retval);
    } catch (e) {
      err = e;
    }
  }
  throw err;
}
async function reflector(oracle: string, asset: xdr.ScVal): Promise<Reading> {
  const v = (await mainnet(oracle, "lastprice", [asset])) as { price: bigint; timestamp: bigint } | null;
  if (!v) throw new Error("Reflector has no price");
  return { price: BigInt(v.price), at: Number(v.timestamp) };
}
/** The token's mainnet contract, found by its name (CODE:ISSUER) in the oracle's own list. */
let ustry: Promise<xdr.ScVal> | null = null;
const ustryAsset = () => (ustry ??= (async () => {
  for (const [kind, c] of (await mainnet(REFLECTOR_DEX, "assets")) as [string, string][])
    if (kind === "Stellar" && (await mainnet(c, "name").catch(() => "")) === USTRY) return enumVal("Stellar", new Address(c).toScVal());
  throw new Error("Reflector no longer lists USTRY");
})().catch((e) => { ustry = null; throw e; }));

const FEEDS = [
  { key: "relay_oracle_xau_reflector", asset: "XAU", name: "XAU/USD (Reflector mainnet)", read: () => reflector(REFLECTOR_FX, enumVal("Other", sym("XAU"))) },
  { key: "relay_oracle_xau_goldapi", asset: "XAU", name: "XAU/USD (gold-api.com)", read: () => goldApi("XAU") },
  { key: "relay_oracle_xag", asset: "XAG", name: "XAG/USD (gold-api.com)", read: () => goldApi("XAG") },
  { key: "relay_oracle_ustry", asset: "USTRY", name: "USTRY/USDC (Reflector mainnet)", read: async () => reflector(REFLECTOR_DEX, await ustryAsset()) },
].filter((f) => d[f.key] && (!only || only.includes(f.key)));
if (!FEEDS.length) throw new Error("no relay oracle in deployments; run scripts/relay-silver.sh and scripts/real-prices.sh first");

async function latestCloseTime(): Promise<number> {
  const l = await server.getLatestLedger();
  const r = await fetch((server as unknown as { serverURL: { toString(): string } }).serverURL.toString(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLedgers", params: { startLedger: l.sequence, pagination: { limit: 1 } } }),
  }).then((x) => x.json());
  return Number(r.result?.ledgers?.[0]?.ledgerCloseTime ?? Math.floor(Date.now() / 1000) - 10);
}

async function post(f: (typeof FEEDS)[number]) {
  const [src, close] = await Promise.all([f.read(), retryRead(latestCloseTime)]);
  if (!(src.price > 0n) || !Number.isFinite(src.at)) throw new Error("source price or time invalid");
  const ts = Math.floor(close / RES) * RES;
  const say = (m: string) => console.log(`${new Date(ts * 1000).toISOString()}  RELAY  ${f.name} ${m}`);
  const age = Math.floor(Date.now() / 1000) - src.at;
  if (age > MAX_AGE) return say(`skip: source is ${age}s old (market closed?), last record kept`);
  const asset = enumVal("Other", sym(f.asset));
  const sim0 = await retryRead(async () => server.simulateTransaction(await buildTx(admin, invokeOp(d[f.key], "lastprice", [asset]))));
  if (!rpc.Api.isSimulationSuccess(sim0)) throw new Error((sim0 as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]);
  const last = scValToNative(sim0.result!.retval) as { price: bigint; timestamp: bigint } | null;
  if (last && ts <= Number(last.timestamp)) return say("skip: slot already recorded");
  if (last) {
    const diff = src.price > last.price ? src.price - last.price : last.price - src.price;
    if (diff * 10_000n > last.price * BigInt(MAX_MOVE_BPS)) return say(`skip: move ${Number((diff * 10_000n) / last.price)} bps exceeds ${MAX_MOVE_BPS} bps; check the source`);
  }
  const tx = await buildTx(admin, invokeOp(d[f.key], "set_price", [asset, nativeToScVal(src.price, { type: "i128" }), u64(ts)]));
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error((sim as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(admin);
  await sendAndWait(prepared);
  say(`${(Number(src.price) / 1e14).toFixed(4)} (${age}s old)`);
}

// one at a time: every post uses the same key's next sequence number
let failed = 0;
async function round() {
  failed = 0;
  for (const f of FEEDS)
    await post(f).catch(() => post(f)).catch((e) => (failed++, console.error(`relay ${f.name} failed: ${(e as Error).message.slice(0, 200)}`)));
}
await round();
if (once) process.exit(failed ? 1 : 0);
for (;;) {
  const now = Math.floor(Date.now() / 1000);
  await new Promise((r) => setTimeout(r, ((Math.floor(now / RES) + 1) * RES + 15 - now) * 1000));
  await round();
}
