/**
 * Bridge TESTUSD from Stellar to Arbitrum Sepolia through the LayerZero OFT:
 * the Stellar adapter locks the TESTUSD, the EVM SideriqTestUSD OFT mints the
 * same amount to the recipient. This is how a user gets TESTUSD on Arbitrum
 * before submitting a funded intent there. TEST TOKENS, NO VALUE.
 *
 *   node --experimental-strip-types scripts/ts/oft-bridge.ts <0xEvmRecipient> <amount TESTUSD> [stellar identity]
 */
import { rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { addr, buildTx, cliKeypair, deployments, evidence, explorer, i128, invokeOp, sendAndWait, server, struct } from "./lib.ts";

const d = deployments();
const [to, amountArg, who] = process.argv.slice(2);
if (!/^0x[0-9a-fA-F]{40}$/.test(to ?? "") || !amountArg) throw new Error("usage: oft-bridge.ts <0xEvmRecipient> <amount TESTUSD> [stellar identity]");
const user = cliKeypair(who ?? "sideriq-user");
// shared decimals 6 vs local 7: whole multiples of 10 base units
const amount = (BigInt(Math.round(Number(amountArg) * 1e7)) / 10n) * 10n;
const EVM_EID = 40231;
const bytes = (b: Buffer) => xdr.ScVal.scvBytes(b);
const sendParam = struct({
  dst_eid: xdr.ScVal.scvU32(EVM_EID),
  to: bytes(Buffer.from(to.slice(2).toLowerCase().padStart(64, "0"), "hex")),
  amount_ld: i128(amount),
  min_amount_ld: i128(amount),
  extra_options: bytes(Buffer.alloc(0)),
  compose_msg: bytes(Buffer.alloc(0)),
  oft_cmd: bytes(Buffer.alloc(0)),
});

async function simulate(fn: string, args: xdr.ScVal[]) {
  const tx = await buildTx(user, invokeOp(d.testusd_oft, fn, args));
  const s = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
  return { tx, s };
}

const q = await simulate("quote_send", [addr(user.publicKey()), sendParam, xdr.ScVal.scvBool(false)]);
const fee = scValToNative(q.s.result!.retval) as { native_fee: bigint; zro_fee: bigint };
console.log(`bridging ${Number(amount) / 1e7} TESTUSD to ${to}; LayerZero fee ${Number(fee.native_fee) / 1e7} XLM`);
const { tx, s } = await simulate("send", [
  addr(user.publicKey()),
  sendParam,
  struct({ native_fee: i128(BigInt(fee.native_fee)), zro_fee: i128(BigInt(fee.zro_fee)) }),
  addr(user.publicKey()),
]);
const a = rpc.assembleTransaction(tx, s).build();
a.sign(user);
const { hash } = await sendAndWait(a);
console.log("OFT send ->", explorer(hash));
console.log(`LayerZero Scan: https://testnet.layerzeroscan.com/tx/${hash}`);
evidence({ kind: "oft_bridge_stellar_to_evm", tx: hash, from: user.publicKey(), to, amount: amount.toString(), lz_fee_stroops: String(fee.native_fee) });
