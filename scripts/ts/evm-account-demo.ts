/**
 * TESTNET end-to-end check of the EVM-key Stellar account, with an ethers
 * Wallet standing in for MetaMask (it produces the identical
 * eth_signTypedData_v4 signature):
 *
 *   1. a fresh Ethereum key and a throwaway fee-payer G account (friendbot);
 *      the fee payer holds nothing and has no authority over the account,
 *   2. factory.deploy(owner) at the predicted address,
 *   3. TESTUSD sent to the account,
 *   4. protected_buy as the account: gold + protection in one transaction,
 *      authorised only by the EIP-712 signature (checked in __check_auth),
 *   5. negative case: the same call signed by another Ethereum key fails.
 *
 *   node --experimental-strip-types scripts/ts/evm-account-demo.ts
 */
import { Wallet } from "ethers";
import { Keypair, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { evmOwnerBytes, signEvmAccountEntries } from "../../packages/sdk/src/evm.ts";
import { PASSPHRASE, S7, addr, buildTx, cliKeypair, deployments, enumVal, evidence, explorer, i128, invokeOp, sendAndWait, server, struct, sym, u64 } from "./lib.ts";

const d = deployments();
if (!d.evm_account_factory) throw new Error("run deploy-evm-account.ts first");
const SPEND = 100n * S7;
const OFFER = BigInt(process.env.OFFER_ID ?? "5");
const ADAPTER = d[process.env.ADAPTER ?? "aquarius_adapter"];

const owner = Wallet.createRandom();
const fee = Keypair.random();
console.log("EVM owner", owner.address, "| fee payer", fee.publicKey());
await fetch(`https://friendbot.stellar.org/?addr=${fee.publicKey()}`).then((r) => {
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
});

async function sim(contract: string, fn: string, args: xdr.ScVal[]) {
  const s = await server.simulateTransaction(await buildTx(fee, invokeOp(contract, fn, args)));
  if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  return s;
}
const read = async (c: string, fn: string, args: xdr.ScVal[] = []) => {
  const rv = (await sim(c, fn, args)).result?.retval;
  return rv ? scValToNative(rv) : undefined;
};

/** Send a call; entries of `account` are signed by `signer` (EIP-712), the fee payer signs the envelope. */
async function send(contract: string, fn: string, args: xdr.ScVal[], account?: string, signer?: Wallet, payer: Keypair = fee) {
  let tx = await buildTx(payer, invokeOp(contract, fn, args));
  let s = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  if (account && signer) {
    const latest = (await server.getLatestLedger()).sequence;
    const auth = await signEvmAccountEntries(
      s.result?.auth ?? [],
      account,
      (json) => {
        const t = JSON.parse(json);
        return signer.signTypedData(t.domain, { StellarAuthorization: t.types.StellarAuthorization }, t.message);
      },
      PASSPHRASE,
      latest + 60,
    );
    tx = await buildTx(payer, invokeOp(contract, fn, args, auth));
    s = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn} (signed): ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  }
  const a = rpc.assembleTransaction(tx, s).build();
  a.sign(payer);
  const { hash, result } = await sendAndWait(a);
  console.log(`${fn} -> ${explorer(hash)}`);
  return { hash, value: result.returnValue ? scValToNative(result.returnValue) : undefined, cpu: (s as { cost?: { cpuInsns?: string } }).cost?.cpuInsns };
}

// 2. account at the predicted address ----------------------------------------------------
const ownerArg = xdr.ScVal.scvBytes(Buffer.from(evmOwnerBytes(owner.address)));
const predicted = String(await read(d.evm_account_factory, "address_of", [ownerArg]));
const dep = await send(d.evm_account_factory, "deploy", [ownerArg]);
const account = String(dep.value);
if (account !== predicted) throw new Error(`deployed ${account}, predicted ${predicted}`);
console.log("Stellar account", account, "(matches the predicted address)");

// 3. fund it (TESTUSD from the deployer, a test token) ----------------------------------
const deployer = cliKeypair("sideriq-deployer");
await send(d.testusd, "transfer", [addr(deployer.publicKey()), addr(account), i128(300n * S7)], undefined, undefined, deployer);

// 4. protected_buy authorised by the EVM key ---------------------------------------------
const offer = (await read(d.options_market, "offer", [u64(OFFER)])) as { payoff: [string, bigint, bigint?]; expiry: bigint };
const out = BigInt((await read(ADAPTER, "quote_exact_in", [addr(d.testusd), addr(d.tgold), i128(SPEND)])) as bigint);
const minOut = (out * 99n) / 100n;
const [premium] = (await read(d.options_market, "quote_fill", [u64(OFFER), i128(minOut)])) as [bigint, bigint];
const payoff = offer.payoff[0] === "Put" ? enumVal("Put", i128(offer.payoff[1])) : enumVal("PutSpread", i128(offer.payoff[1]), i128(offer.payoff[2]!));
const terms = struct({
  spot_amount_in: i128(SPEND),
  min_qty_out: i128(minOut),
  limit_price: i128((SPEND * S7 + minOut - 1n) / minOut),
  payoff,
  protect_qty: i128(minOut),
  max_premium: i128(BigInt(premium)),
  expiry_min: u64(offer.expiry),
  expiry_max: u64(offer.expiry),
});
const args = [addr(account), sym("TGOLD"), terms, addr(ADAPTER), u64(OFFER), u64(BigInt(Math.floor(Date.now() / 1000) + 600))];

// 5. negative first: another Ethereum key cannot act for this account
let rejected = false;
try {
  await send(d.order_engine, "protected_buy", args, account, Wallet.createRandom());
} catch (e) {
  rejected = true;
  console.log("other EVM key rejected:", (e as Error).message.slice(0, 120));
}
if (!rejected) throw new Error("a foreign EVM key was accepted");

const buy = await send(d.order_engine, "protected_buy", args, account, owner);
const r = buy.value as Record<string, bigint>;
const gold = BigInt((await read(d.tgold, "balance", [addr(account)])) as bigint);
console.log(`bought ${Number(r.received) / 1e7} TGOLD, option position #${r.option_position}, premium ${Number(r.premium) / 1e7} TESTUSD; account TGOLD balance ${Number(gold) / 1e7}`);

evidence({
  kind: "evm_account_protected_buy",
  factory: d.evm_account_factory,
  account,
  evm_owner: owner.address,
  deploy_tx: dep.hash,
  protected_buy_tx: buy.hash,
  received_tgold: String(r.received),
  option_position: String(r.option_position),
  premium: String(r.premium),
  sim_cpu_insns: buy.cpu,
  foreign_key_rejected: rejected,
  note: "Stellar account owned by a fresh Ethereum key; protected_buy authorised only by an EIP-712 (eth_signTypedData_v4) signature, verified on-chain via secp256k1_recover. Fee payer is a throwaway friendbot account with no authority.",
});
