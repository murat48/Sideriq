import { Address, Asset, BASE_FEE, Horizon, Keypair, Operation, StrKey, type Transaction, TransactionBuilder, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import deployments from "../../../../../deployments/testnet.json";

/**
 * TESTNET faucet for TESTUSD (a test token with no value).
 *
 * Pays from a dedicated distribution account, never from the issuer, so a
 * leaked key can only give away that account's test balance. The secret is
 * read from the server-only env var FAUCET_SECRET (never NEXT_PUBLIC_*) and is
 * never returned or logged. Without it the faucet reports "not configured".
 */
export const dynamic = "force-dynamic";

const AMOUNT = "5000";
const PER_ADDRESS_MS = 24 * 3600 * 1000;
const GLOBAL_PER_HOUR = 60;
const PASSPHRASE = "Test SDF Network ; September 2015";
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const soroban = new rpc.Server("https://soroban-testnet.stellar.org");

/** C-addresses (smart accounts) have no trustlines: pay them through the TESTUSD Stellar Asset Contract. */
async function preparePayment(kp: Keypair, to: string) {
  const D = deployments as Record<string, string>;
  const src = await soroban.getAccount(kp.publicKey());
  const amount = nativeToScVal(BigInt(AMOUNT) * 10_000_000n, { type: "i128" });
  const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(
      Operation.invokeContractFunction({
        contract: D.testusd,
        function: "transfer",
        args: [new Address(kp.publicKey()).toScVal(), new Address(to).toScVal(), amount],
      }),
    )
    .setTimeout(60)
    .build();
  return soroban.prepareTransaction(tx);
}
async function payContract(kp: Keypair, to: string): Promise<string> {
  // an RPC node can be a few seconds behind; nothing has been sent yet, so trying again cannot pay twice
  const again = () => new Promise((res) => setTimeout(res, 3000)).then(() => preparePayment(kp, to));
  const tx = await preparePayment(kp, to).catch(again).catch(again);
  tx.sign(kp);
  return confirm(tx);
}
async function confirm(tx: Transaction): Promise<string> {
  const sent = await soroban.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("send failed");
  for (let i = 0; i < 30; i++) {
    const r = await soroban.getTransaction(sent.hash);
    if (r.status === "SUCCESS") return sent.hash;
    if (r.status === "FAILED") throw new Error("failed");
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error("timeout");
}

/** One payment at a time: every payment uses the distribution account's next sequence number. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(pay: () => Promise<T>): Promise<T> {
  const r = queue.then(pay);
  queue = r.catch(() => {});
  return r;
}

const lastByAddress = new Map<string, number>();
let windowStart = 0;
let windowCount = 0;

export async function POST(req: Request) {
  const secret = process.env.FAUCET_SECRET;
  if (!secret) return Response.json({ error: "The test faucet is not configured on this server." }, { status: 503 });

  const { address } = (await req.json().catch(() => ({}))) as { address?: string };
  const isContract = !!address && StrKey.isValidContract(address);
  if (!address || (!isContract && !StrKey.isValidEd25519PublicKey(address)))
    return Response.json({ error: "Send a valid Stellar address (G… or C…)." }, { status: 400 });

  const now = Date.now();
  const last = lastByAddress.get(address) ?? 0;
  if (now - last < PER_ADDRESS_MS) return Response.json({ error: "This address already received test TESTUSD today." }, { status: 429 });
  if (now - windowStart > 3600_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (windowCount >= GLOBAL_PER_HOUR) return Response.json({ error: "The faucet is busy, try again later." }, { status: 429 });

  const [code, issuer] = (deployments as Record<string, string>).testusd_asset.split(":");
  const asset = new Asset(code, issuer);
  try {
    if (isContract) {
      const kp = Keypair.fromSecret(secret);
      lastByAddress.set(address, now);
      windowCount++;
      return Response.json({ hash: await inTurn(() => payContract(kp, address)), amount: AMOUNT });
    }
    const dest = await horizon.loadAccount(address).catch(() => null);
    if (!dest) return Response.json({ error: "Fund the account with test XLM first." }, { status: 400 });
    if (!dest.balances.some((b) => "asset_code" in b && b.asset_code === code && b.asset_issuer === issuer))
      return Response.json({ error: "Add the TESTUSD trustline first." }, { status: 400 });

    const kp = Keypair.fromSecret(secret);
    lastByAddress.set(address, now);
    windowCount++;
    const r = await inTurn(async () => {
      const src = await soroban.getAccount(kp.publicKey()); // the same node the other payments are confirmed on
      const tx = new TransactionBuilder(src, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
        .addOperation(Operation.payment({ destination: address, asset, amount: AMOUNT }))
        .setTimeout(60)
        .build();
      tx.sign(kp);
      return { hash: await confirm(tx) };
    });
    return Response.json({ hash: r.hash, amount: AMOUNT });
  } catch {
    lastByAddress.delete(address);
    return Response.json({ error: "The faucet payment failed. Try again in a minute." }, { status: 502 });
  }
}
