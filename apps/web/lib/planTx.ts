"use client";
import { scValToNative } from "@stellar/stellar-sdk";
import { D } from "./config";
import { addr, server, sym } from "./stellar";

/**
 * Which transaction made each purchase and sale of an account's plans. The contracts do not store
 * transaction hashes, so they come from the contract events. The RPC keeps events for about a week;
 * what was found once is remembered in this browser.
 */
type Found = { to: number; tx: Record<string, string> };

const PLANS = [D.auto_buy_v1, D.auto_buy_v2, D.auto_buy_v3, D.auto_buy].filter(Boolean);
const SALES = [D.auto_switch_v1, D.auto_switch_v2, D.auto_switch, D.order_engine].filter(Boolean);

export const planKey = (contract: string, id: bigint) => `${contract}:${id}`;
/** `at` is the purchase's ledger time, which is unique within a plan. */
export const buyKey = (contract: string, id: bigint, at: bigint) => `${contract}:${id}:${at}`;
export const saleKey = (order: bigint, thenBuy: boolean) => `${thenBuy ? D.auto_switch : D.order_engine}:${order}`;

const topic = (name: string, owner: string) => [sym(name).toXDR("base64"), "*", addr(owner).toXDR("base64")];
const ledgerOf = (cursor: string) => Number(BigInt(cursor.split("-")[0]) >> 32n);

async function scan(owner: string): Promise<Record<string, string>> {
  const store = `sideriq.planTx.${D.auto_buy}.${owner}`;
  let f: Found = { to: 0, tx: {} };
  try {
    f = JSON.parse(localStorage.getItem(store) ?? "") as Found;
  } catch {
    /* nothing remembered yet */
  }
  const h = await server.getHealth();
  if (f.to > h.latestLedger) f = { to: 0, tx: {} }; // the testnet was reset
  const startLedger = Math.max(f.to, h.oldestLedger + 20); // the first time everything the RPC still has, later only what is new
  const filters = [
    { type: "contract" as const, contractIds: PLANS, topics: [topic("plan_created", owner), topic("plan_run", owner)] },
    { type: "contract" as const, contractIds: SALES, topics: [topic("switch_done", owner), topic("order_executed", owner)] },
  ];
  // one answer covers at most 10,000 ledgers; a week is 13 of them
  let r = await server.getEvents({ startLedger, filters, limit: 200 });
  for (let i = 0; i < 40; i++) {
    for (const e of r.events) {
      const [name, id] = e.topic.map((t) => scValToNative(t)) as [string, bigint];
      const key = `${e.contractId}:${id}`;
      f.tx[name === "plan_run" ? `${key}:${Date.parse(e.ledgerClosedAt) / 1000}` : key] = e.txHash;
    }
    f.to = Math.min(ledgerOf(r.cursor), h.latestLedger);
    if (ledgerOf(r.cursor) >= h.latestLedger) break;
    r = await server.getEvents({ cursor: r.cursor, filters, limit: 200 });
  }
  try {
    localStorage.setItem(store, JSON.stringify(f));
  } catch {
    /* storage is full or blocked: it is only a cache */
  }
  return f.tx;
}

const running = new Map<string, Promise<Record<string, string>>>();
/** All cards of an account share one scan at a time. */
export function planTxs(owner: string): Promise<Record<string, string>> {
  const now = running.get(owner);
  if (now) return now;
  const p = scan(owner).finally(() => running.delete(owner));
  running.set(owner, p);
  return p;
}
