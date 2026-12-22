import { Contract, JsonRpcProvider, Wallet, getAddress, isAddress } from "ethers";
import arbitrum from "../../../../../deployments/arbitrum-sepolia.json";

/**
 * TESTNET faucet for TESTUSD on Arbitrum Sepolia (the SIDERIQ OFT, a test
 * token with no value), so a user coming from Ethereum can pay for a
 * cross-chain order without touching Stellar first.
 *
 * Pays from a dedicated faucet wallet that holds bridged TESTUSD and a little
 * ETH for gas; the OFT has no mint function, so the faucet can only give away
 * what was bridged to it. The key is the server-only env var EVM_FAUCET_KEY
 * (never NEXT_PUBLIC_*) and is never returned or logged. Without it the faucet
 * reports "not configured".
 *
 * Only addresses that already hold MIN_ETH get paid: without ETH the TESTUSD
 * cannot be used (approve + submit need gas), and requiring it makes draining
 * the faucet with fresh addresses cost a public-faucet ETH claim per address.
 */
export const dynamic = "force-dynamic";

const AMOUNT = 20_000_000_000n; // 2,000 TESTUSD (7 decimals)
const PER_ADDRESS_MS = 24 * 3600 * 1000;
const GLOBAL_PER_HOUR = 60;
const RPC = "https://sepolia-rollup.arbitrum.io/rpc";
const MIN_ETH = 500_000_000_000_000n; // 0.0005 ETH: enough for approve + submit + LayerZero fee
const ERC20 = ["function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"];

const lastByAddress = new Map<string, number>();
let windowStart = 0;
let windowCount = 0;
let queue: Promise<unknown> = Promise.resolve();

export async function POST(req: Request) {
  const key = process.env.EVM_FAUCET_KEY;
  const token = (arbitrum as Record<string, unknown>).testusd_oft as string | undefined;
  if (!key || !token) return Response.json({ error: "The Arbitrum test faucet is not configured on this server." }, { status: 503 });

  const { address } = (await req.json().catch(() => ({}))) as { address?: string };
  if (!address || !isAddress(address)) return Response.json({ error: "Send a valid EVM address." }, { status: 400 });
  const to = getAddress(address);

  // checked before the rate limits, so a refused request does not use up the address's daily drip
  let eth: bigint;
  try {
    eth = await new JsonRpcProvider(RPC, 421614, { staticNetwork: true }).getBalance(to);
  } catch {
    return Response.json({ error: "Could not reach Arbitrum Sepolia. Try again in a minute." }, { status: 502 });
  }
  if (eth < MIN_ETH)
    return Response.json(
      { error: "Get a little test ETH first (at least 0.0005 ETH on Arbitrum Sepolia): it pays the fees to use TESTUSD.", code: "need_eth" },
      { status: 403 },
    );

  const now = Date.now();
  if (now - (lastByAddress.get(to) ?? 0) < PER_ADDRESS_MS) return Response.json({ error: "This address already received test TESTUSD today." }, { status: 429 });
  if (now - windowStart > 3600_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (windowCount >= GLOBAL_PER_HOUR) return Response.json({ error: "The faucet is busy, try again later." }, { status: 429 });
  lastByAddress.set(to, now);
  windowCount++;

  // One payment at a time, so concurrent requests never reuse a nonce.
  const run = async () => {
    const provider = new JsonRpcProvider(RPC, 421614, { staticNetwork: true });
    const wallet = new Wallet(key, provider);
    const usd = new Contract(token, ERC20, wallet);
    if ((await usd.balanceOf(wallet.address)) < AMOUNT) throw new Error("empty");
    const tx = await usd.transfer(to, AMOUNT);
    await tx.wait();
    return tx.hash as string;
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  try {
    const hash = await p;
    return Response.json({ hash, amount: "2000" });
  } catch (e) {
    lastByAddress.delete(to);
    const empty = (e as Error).message === "empty";
    return Response.json({ error: empty ? "The faucet is empty. Try again later." : "The faucet payment failed. Try again in a minute." }, { status: empty ? 503 : 502 });
  }
}
