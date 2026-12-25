/**
 * The switch part of the order bot: "when gold reaches this price, sell it and buy the bond".
 *
 * For each open switch order whose price is reached, it simulates `execute` for every pair of
 * venues and sends the one that brings the owner the most. The contract
 * (contracts/stellar/contracts/auto_switch) checks prices, amounts and the trigger itself. After its
 * deadline an order is expired, which returns the deposit to the owner.
 */
import { rpc } from "@stellar/stellar-sdk";
import { addr, deployments, explorer, sym, u64 } from "./lib.ts";
import type { Keeper } from "./keeper-core.ts";

const d = deployments();
const REASONS: Record<string, string> = {
  "1": "switch orders are paused", "3": "already closed", "6": "one of the two assets is not tradable now", "8": "price not reached",
  "11": "a pool is further from the market price than the order allows",
};
interface Switch {
  id: bigint; owner: string; status: [string]; usd: bigint; received: bigint;
  terms: { from: string; to: string; amount: bigint; trigger: bigint; above: boolean; deadline: bigint };
}
type Sim = Awaited<ReturnType<Keeper["sim"]>>;
interface Ctx {
  k: Keeper;
  log: (m: string) => void;
  send: (s: Sim) => Promise<string>;
  venuesFor: (instrument: string) => string[];
  maxFee: number;
}
const n4 = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const closed = new Set<string>();
/** Earlier orders stay in the contract that holds them. */
const CONTRACTS = [d.auto_switch_v1, d.auto_switch_v2, d.auto_switch].filter(Boolean);
const tag = (contract: string) => (contract === d.auto_switch_v1 ? "v1 " : contract === d.auto_switch_v2 ? "v2 " : "");

export async function switchRound(ctx: Ctx) {
  for (const contract of CONTRACTS) await roundOf(ctx, contract);
}

async function roundOf({ k, log, send, venuesFor, maxFee }: Ctx, contract: string) {
  const key = (id: number | bigint) => `${contract}:${id}`;
  const count = Number((await k.sim(contract, "order_count", [])).value);
  const ids = Array.from({ length: count }, (_, i) => i + 1).filter((id) => !closed.has(key(id)));
  const open: Switch[] = [];
  for (let i = 0; i < ids.length; i += 8)
    await Promise.all(ids.slice(i, i + 8).map(async (id) => {
      const o = (await k.sim(contract, "order", [u64(id)])).value as Switch;
      if (o.status[0] === "Open") open.push(o);
      else closed.add(key(id));
    }));
  const prices = new Map<string, bigint | null>();
  for (const id of new Set(open.flatMap((o) => [o.terms.from, o.terms.to])))
    prices.set(id, await k.sim(d.registry, "spot_price", [sym(id)]).then((r) => BigInt((r.value as { price: bigint }).price)).catch(() => null));
  // one at a time: every transaction uses this key's next sequence number
  for (const o of open.sort((a, b) => Number(a.id - b.id))) await handle(o).catch((e) => log(`${tag(contract)}switch #${o.id}: ${(e as Error).message.slice(0, 160)}; retrying`));

  async function handle(o: Switch) {
    const t = o.terms;
    const now = Date.now() / 1000;
    // 60 s margin: the ledger clock trails wall time
    if (now > Number(t.deadline) + 60) {
      const hash = await send(await k.sim(contract, "expire", [u64(o.id)]));
      closed.add(key(o.id));
      return log(`${tag(contract)}switch #${o.id}: expired, ${n4(t.amount)} ${t.from} returned to the owner -> ${explorer(hash)}`);
    }
    if (now >= Number(t.deadline)) return;
    const wait = (why: string) => log(`${tag(contract)}switch #${o.id} (${n4(t.amount)} ${t.from} to ${t.to} at ${n4(t.trigger)}): waiting, ${why}`);
    const price = prices.get(t.from);
    if (!price || !prices.get(t.to)) return wait("no live market price");
    if (t.above ? price < t.trigger : price > t.trigger) return wait(REASONS["8"]);

    let why = "";
    const pairs = venuesFor(t.from).flatMap((s) => venuesFor(t.to).map((b) => [s, b] as const));
    const tries = await Promise.all(pairs.map(async ([sellOn, buyOn]) => {
      try {
        const s = await k.sim(contract, "execute", [u64(o.id), addr(d[sellOn]), addr(d[buyOn])]);
        const fee = Number((s.s as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee) / 1e7;
        if (fee > maxFee) {
          why = `network fee ${fee.toFixed(0)} XLM is too high`;
          return null;
        }
        return { sellOn, buyOn, s, r: s.value as Switch };
      } catch (e) {
        const code = (e as Error).message.match(/Error\(Contract, #(\d+)\)/)?.[1];
        why = (code && REASONS[code]) ?? (e as Error).message.slice(0, 120);
        return null;
      }
    }));
    const best = tries.filter((x) => x !== null).sort((a, b) => (b.r.received > a.r.received ? 1 : -1))[0];
    if (!best) return wait(why);
    const hash = await send(best.s);
    closed.add(key(o.id));
    log(`${tag(contract)}switch #${o.id}: ${n4(t.amount)} ${t.from} sold for ${n4(best.r.usd)} TESTUSD on ${best.sellOn}, ${n4(best.r.received)} ${t.to} bought on ${best.buyOn} -> ${explorer(hash)}`);
  }
}
