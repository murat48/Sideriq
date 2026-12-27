/**
 * Order bot (TESTNET): executes waiting orders that were created directly on
 * Stellar, makes the next buy of every auto-buy plan (plans.ts), executes switch orders
 * ("sell gold, buy the bond", switches.ts), and settles guaranteed
 * prices and shared gains (gains.ts) on their date and pays them out, so none of it needs anybody at the screen.
 *
 * Every round, for each open order in the engine:
 *   StopLoss / Sell / Buy  -> simulate `execute` on every venue; if any passes the
 *                             engine's own checks (trigger, limit, min-out), send
 *                             it to the venue that pays the most
 *   past its deadline      -> `expire`, which returns the escrow to the owner
 *
 * And for each option position:
 *   past its settlement time -> `settle` (the contract finds the expiry price itself; without
 *                             one it answers AwaitingPrice, and voids after 24 h)
 *   settled or void        -> `claim` for buyer and writer: pays what each is owed, to
 *                             their own account
 *
 * Left alone: cross-chain orders (crosschain-watch.ts drives those), Protected
 * orders (filled in the transaction that creates them), and orders that live for
 * 15 minutes or less: those are "buy/sell now" orders whose owner is about to sign the
 * second step, and executing first would make that signature fail.
 *
 * All these calls are permissionless and pay the entitled account only. This
 * key can pay fees and nothing else.
 *
 *   npm run orders [-- --once]        (also started by `npm run demo`)
 *   ORDER_BOT=<cli identity, default sideriq-orders>  POLL_MS=<ms, default 20000>
 */
import { rpc, xdr } from "@stellar/stellar-sdk";
import { addr, cliKeypair, deployments, explorer, sendAndWait, u64 } from "./lib.ts";
import { Keeper } from "./keeper-core.ts";
import { planRound } from "./plans.ts";
import { switchRound } from "./switches.ts";
import { gainRound } from "./gains.ts";

const d = deployments();
const once = process.argv.includes("--once");
const POLL_MS = Number(process.env.POLL_MS ?? 20_000);
const NOW_ORDER_SECS = 15 * 60;
const MAX_FEE_XLM = 30; // skip a venue whose call would also pay for a large storage renewal
const REASONS: Record<string, string> = {
  "1": "the engine is paused", "4": "already closed", "10": "price limit not reached", "11": "the pool pays less than the order's minimum",
  "12": "trigger price not reached",
};

interface Order {
  id: bigint; owner: string; instrument: string; kind: [string, ...bigint[]]; escrow_amount: bigint; deadline: bigint;
  created_at: bigint; status: [string]; remote_ref?: Uint8Array | null;
}

const lastLine = new Map<string, number>();
/** The same line is printed at most every 30 minutes. */
const log = (m: string) => {
  const now = Date.now();
  if (now - (lastLine.get(m) ?? 0) < 30 * 60_000) return;
  lastLine.set(m, now);
  console.log(`[orders ${new Date().toISOString().slice(11, 19)}] ${m}`);
};
const k = new Keeper(cliKeypair(process.env.ORDER_BOT ?? "sideriq-orders"), () => {});
const venuesFor = (instrument: string) => ["soroswap_adapter", ...(instrument === "TGOLDSIM" ? [] : ["aquarius_adapter"]), ...(instrument === "TGOLD" ? ["test_amm"] : [])].filter((v) => d[v]);
const n4 = (v: bigint) => (Number(v) / 1e7).toFixed(4);
const reason = (m: string, kind: string) => {
  const code = m.match(/Error\(Contract, #(\d+)\)/)?.[1];
  if (!code) return m.slice(0, 120);
  // other codes come from the price source or from the venue itself
  return REASONS[code] ?? (kind === "StopLoss" ? "no fresh reference price, or the pool pays less than the order's minimum" : "price limit not reached");
};

const finished = new Set<number>();
const waiting = new Map<number, Order>();

async function send(s: Awaited<ReturnType<Keeper["sim"]>>) {
  const a = rpc.assembleTransaction(s.tx, s.s as rpc.Api.SimulateTransactionSuccessResponse).build();
  a.sign(k.kp);
  return (await sendAndWait(a)).hash;
}

async function handle(id: number, o: Order) {
  const now = Math.floor(Date.now() / 1000);
  const [kind, amount] = o.kind;
  // 60 s margin: the ledger clock trails wall time
  if (now > Number(o.deadline) + 60) {
    const s = await k.sim(d.order_engine, "expire", [u64(id)]);
    const hash = await send(s);
    finished.add(id);
    log(`#${id} ${kind} ${o.instrument}: expired, ${n4(BigInt(s.value as bigint))} returned to the owner -> ${explorer(hash)}`);
    return;
  }
  if (now >= Number(o.deadline) || kind === "Protected" || Number(o.deadline) - Number(o.created_at) <= NOW_ORDER_SECS) return;

  const tries = await Promise.all(
    venuesFor(o.instrument).map(async (venue) => {
      try {
        const s = await k.sim(d.order_engine, "execute", [u64(id), addr(d[venue]), xdr.ScVal.scvVoid()]);
        const fee = Number((s.s as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee) / 1e7;
        if (fee > MAX_FEE_XLM) return { venue, why: `network fee ${fee.toFixed(0)} XLM is too high` };
        return { venue, s, got: BigInt((s.value as { received: bigint }).received) };
      } catch (e) {
        return { venue, why: reason((e as Error).message, kind) };
      }
    }),
  );
  const best = tries.filter((t) => t.s).sort((a, b) => (b.got! > a.got! ? 1 : -1))[0];
  if (!best) {
    const whys = [...new Set(tries.map((t) => t.why))];
    log(`#${id} ${kind} ${o.instrument} ${n4(BigInt(amount))} at ${n4(BigInt(o.kind[2]))}: waiting (${whys.join("; ")})`);
    return;
  }
  const hash = await send(best.s!);
  finished.add(id);
  log(`#${id} ${kind} ${o.instrument}: executed on ${best.venue}, ${n4(BigInt(amount))} -> ${n4(best.got!)} -> ${explorer(hash)}`);
}

interface Position { id: bigint; owner: string; writer: string; expiry: bigint; status: [string]; settle_price: bigint; buyer_payout: bigint; writer_payout: bigint }
const openPositions = new Map<number, { p: Position; settleAfter: number }>();
const toPay = new Set<string>();
let positionsSeen = 0;

async function cheapSend(fn: string, args: xdr.ScVal[]) {
  const s = await k.sim(d.options_market, fn, args);
  const fee = Number((s.s as rpc.Api.SimulateTransactionSuccessResponse).minResourceFee) / 1e7;
  if (fee > MAX_FEE_XLM) throw new Error(`network fee ${fee.toFixed(0)} XLM is too high`);
  return { hash: await send(s), value: s.value };
}

async function settleRound() {
  const [, count] = (await k.sim(d.options_market, "counts", [])).value as [bigint, bigint];
  while (positionsSeen < Number(count)) {
    const ids = Array.from({ length: Math.min(8, Number(count) - positionsSeen) }, (_, i) => positionsSeen + 1 + i);
    const found = await Promise.all(ids.map(async (id) => {
      const p = (await k.sim(d.options_market, "position", [u64(id)])).value as Position;
      return { id, p, settleAfter: p.status[0] === "Open" ? Number((await k.sim(d.options_market, "settle_after", [u64(id)])).value) : 0 };
    }));
    for (const { id, p, settleAfter } of found) {
      if (p.status[0] === "Open") openPositions.set(id, { p, settleAfter });
      else toPay.add(p.owner).add(p.writer); // finished earlier, perhaps never paid out
    }
    positionsSeen += ids.length;
  }

  const now = Math.floor(Date.now() / 1000);
  for (const [id, { p, settleAfter }] of openPositions) {
    if (now < settleAfter + 10) continue; // the ledger clock trails wall time
    try {
      const { hash, value } = await cheapSend("settle", [u64(id)]);
      const r = value as Position;
      log(r.status[0] === "Voided"
        ? `position #${id}: no price at expiry, void: ${n4(BigInt(r.buyer_payout))} TESTUSD of the premium refunded -> ${explorer(hash)}`
        : `position #${id}: settled at ${n4(BigInt(r.settle_price))}, buyer gets ${n4(BigInt(r.buyer_payout))}, writer ${n4(BigInt(r.writer_payout))} TESTUSD -> ${explorer(hash)}`);
      openPositions.delete(id);
      toPay.add(p.owner).add(p.writer);
    } catch (e) {
      const m = (e as Error).message;
      if (/#16\)/.test(m)) { // AlreadyFinal: somebody else settled it
        openPositions.delete(id);
        toPay.add(p.owner).add(p.writer);
      } else log(`position #${id}: ${/#17\)/.test(m) ? "no usable price for its expiry yet, waiting" : `${m.slice(0, 160)}; retrying`}`);
    }
  }
  for (const who of toPay) {
    try {
      if (BigInt((await k.sim(d.options_market, "credit", [addr(who)])).value as bigint) > 0n) {
        const { hash, value } = await cheapSend("claim", [addr(who)]);
        log(`paid ${n4(BigInt(value as bigint))} TESTUSD to ${who} -> ${explorer(hash)}`);
      }
      toPay.delete(who);
    } catch (e) {
      log(`payment to ${who}: ${(e as Error).message.slice(0, 160)}; retrying`);
    }
  }
}

async function round() {
  const count = Number((await k.sim(d.order_engine, "order_count", [])).value);
  const ids = Array.from({ length: count }, (_, i) => i + 1).filter((id) => !finished.has(id));
  for (let i = 0; i < ids.length; i += 8) {
    await Promise.all(
      ids.slice(i, i + 8).map(async (id) => {
        const o = (await k.sim(d.order_engine, "order", [u64(id)])).value as Order;
        if (o.status[0] !== "Open" || o.remote_ref) {
          finished.add(id);
          waiting.delete(id);
        } else waiting.set(id, o);
      }),
    );
  }
  // one at a time: every transaction uses this key's next sequence number
  for (const [id, o] of [...waiting].sort((a, b) => a[0] - b[0])) {
    await handle(id, o).catch((e) => log(`#${id}: ${(e as Error).message.slice(0, 200)}; retrying`));
    if (finished.has(id)) waiting.delete(id);
  }
}

log(`watching orders in ${d.order_engine} and positions in ${d.options_market}, fees paid by ${k.kp.publicKey()}`);
for (;;) {
  await round().catch((e) => log(`round failed: ${(e as Error).message}; retrying`));
  await planRound({ k, log, send, venuesFor, maxFee: MAX_FEE_XLM }).catch((e) => log(`plan round failed: ${(e as Error).message}; retrying`));
  await switchRound({ k, log, send, venuesFor, maxFee: MAX_FEE_XLM }).catch((e) => log(`switch round failed: ${(e as Error).message}; retrying`));
  await gainRound({ k, log, send, maxFee: MAX_FEE_XLM }).catch((e) => log(`shared gain round failed: ${(e as Error).message}; retrying`));
  await settleRound().catch((e) => log(`settlement round failed: ${(e as Error).message}; retrying`));
  if (once) break;
  await new Promise((r) => setTimeout(r, POLL_MS));
}
