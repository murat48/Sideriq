/**
 * The shared-gain part of the order bot: settles every deal on its date and pays both sides.
 *
 * `settle` and `claim` are permissionless. The contract (contracts/stellar/contracts/gain_share) finds
 * the price at the date itself and pays only the two accounts of the deal.
 */
import { rpc } from "@stellar/stellar-sdk";
import { addr, deployments, explorer, u64 } from "./lib.ts";
import type { Keeper } from "./keeper-core.ts";

const d = deployments();
interface Deal {
  id: bigint; terms: { instrument: string; expiry: bigint; valid_until: bigint }; seller: string; owner?: string | null; token: string;
  status: [string]; settle_price: bigint; to_owner: bigint; to_seller: bigint;
}
type Sim = Awaited<ReturnType<Keeper["sim"]>>;
interface Ctx {
  k: Keeper;
  log: (m: string) => void;
  send: (s: Sim) => Promise<string>;
  maxFee: number;
}
const n4 = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const closed = new Set<number>();
/** "account|token" that may be owed something */
const toPay = new Set<string>();

export async function gainRound({ k, log, send, maxFee }: Ctx) {
  if (!d.gain_share) return;
  const cheap = async (fn: string, args: Parameters<Keeper["sim"]>[2]) => {
    const s = await k.sim(d.gain_share, fn, args);
    const fee = Number((s.s as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee) / 1e7;
    if (fee > maxFee) throw new Error(`network fee ${fee.toFixed(0)} XLM is too high`);
    return { hash: await send(s), value: s.value };
  };
  const owe = (x: Deal) => {
    closed.add(Number(x.id));
    if (x.owner) for (const who of [x.owner, x.seller]) for (const t of [d.testusd, x.token]) toPay.add(`${who}|${t}`);
  };

  const count = Number((await k.sim(d.gain_share, "count", [])).value);
  const ids = Array.from({ length: count }, (_, i) => i + 1).filter((id) => !closed.has(id));
  const active: { x: Deal; from: number }[] = [];
  for (let i = 0; i < ids.length; i += 8)
    await Promise.all(ids.slice(i, i + 8).map(async (id) => {
      const x = (await k.sim(d.gain_share, "deal", [u64(id)])).value as Deal;
      if (x.status[0] === "Active") active.push({ x, from: Number((await k.sim(d.gain_share, "settle_after", [u64(id)])).value) });
      else if (x.status[0] !== "Open") owe(x); // finished earlier, perhaps never paid out
    }));

  const now = Date.now() / 1000;
  // one at a time: every transaction uses this key's next sequence number
  for (const { x, from } of active.sort((a, b) => Number(a.x.id - b.x.id))) {
    if (now < from + 10) continue; // the ledger clock trails wall time
    try {
      const { hash, value } = await cheap("settle", [u64(x.id)]);
      const r = value as Deal;
      log(r.status[0] === "Voided"
        ? `shared gain #${x.id}: no price at its date, both sides get back what they locked -> ${explorer(hash)}`
        : `shared gain #${x.id}: settled at ${n4(r.settle_price)}, owner gets ${n4(r.to_owner)} TESTUSD, seller ${n4(r.to_seller)} ${x.terms.instrument} -> ${explorer(hash)}`);
      owe(r);
    } catch (e) {
      const m = (e as Error).message;
      if (/#13\)/.test(m)) owe(x); // AlreadyFinal: somebody else settled it
      else log(`shared gain #${x.id}: ${/#14\)/.test(m) ? "no usable price for its date yet, waiting" : `${m.slice(0, 160)}; retrying`}`);
    }
  }
  for (const key of toPay) {
    const [who, token] = key.split("|");
    try {
      if (BigInt((await k.sim(d.gain_share, "credit", [addr(who), addr(token)])).value as bigint) > 0n) {
        const { hash, value } = await cheap("claim", [addr(who), addr(token)]);
        log(`paid ${n4(BigInt(value as bigint))} ${token === d.testusd ? "TESTUSD" : "of the asset"} from a shared gain to ${who} -> ${explorer(hash)}`);
      }
      toPay.delete(key);
    } catch (e) {
      log(`shared gain payment to ${who}: ${(e as Error).message.slice(0, 160)}; retrying`);
    }
  }
}
