/**
 * Stellar-side keeper logic for cross-chain intents, shared by the one-shot
 * keeper (crosschain-keeper.ts) and the watcher (crosschain-watch.ts).
 *
 * `advance(orderId)` looks at the on-chain state and does the next step:
 *   Delivered, message-only      -> fund_intent from the labelled TESTUSD test escrow
 *   Delivered, OFT-funded        -> nothing: lz_compose opens the order
 *   Funded, engine order Open    -> execute (best simulated venue + matching offer),
 *                                   or expire once the deadline has passed
 *   Executed / Cancelled         -> send_ack, once per final status
 * Every call is permissionless or keeper-authorized and checked on-chain; the
 * keeper key can only pay fees and the test escrow, never move user funds.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { ROOT, addr, buildTx, deployments, explorer, invokeOp, retryRead, sendAndWait, server, struct, u64 } from "./lib.ts";

const d = deployments();
const OUT = join(ROOT, "deployments", "crosschain-evidence.json");
const i128 = (v: bigint) =>
  xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: xdr.Int64.fromString((v >> 64n).toString()), lo: xdr.Uint64.fromString((v & ((1n << 64n) - 1n)).toString()) }));
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

const oz = (v: bigint) => (Number(v) / 1e7).toFixed(4);

export const ACK = { RECEIVED: 1, FUNDED: 2, EXECUTED: 3, CANCELLED: 4 } as const;
export const VENUES = (process.env.ADAPTER ? [process.env.ADAPTER] : ["soroswap_adapter", "aquarius_adapter"]).filter((k) => d[k]);

export function crosschainEvidence(orderHex: string, e: Record<string, unknown>) {
  const list = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : [];
  list.push({ at: new Date().toISOString(), order_id: "0x" + orderHex, ...e });
  writeFileSync(OUT, JSON.stringify(list, null, 2) + "\n");
}

export class Keeper {
  readonly kp: Keypair;
  readonly log: (m: string) => void;
  constructor(kp: Keypair, log: (m: string) => void = console.log) {
    this.kp = kp;
    this.log = log;
  }

  async sim(contract: string, fn: string, args: xdr.ScVal[]) {
    const tx = await buildTx(this.kp, invokeOp(contract, fn, args));
    const s = await retryRead(() => server.simulateTransaction(tx));
    if (!rpc.Api.isSimulationSuccess(s)) throw new Error(`${fn}: ${(s as rpc.Api.SimulateTransactionErrorResponse).error.split("\n")[0]}`);
    return { tx, s, value: s.result?.retval ? scValToNative(s.result.retval) : undefined };
  }

  async send(contract: string, fn: string, args: xdr.ScVal[]) {
    const { tx, s, value } = await this.sim(contract, fn, args);
    const a = rpc.assembleTransaction(tx, s).build();
    a.sign(this.kp);
    const { hash } = await sendAndWait(a);
    this.log(`${fn} -> ${explorer(hash)}`);
    return { hash, value };
  }

  async intent(orderHex: string): Promise<Record<string, unknown> | undefined> {
    return (await this.sim(d.gateway, "intent", [key(orderHex)])).value as Record<string, unknown> | undefined;
  }

  async ackStatus(orderHex: string) {
    return (await this.sim(d.gateway, "ack_status", [key(orderHex)])).value as [number, bigint, bigint, bigint];
  }

  /**
   * Newest open offer with the order's exact payoff, an expiry in its window and
   * enough unsold capacity for its protection quantity. If none fits, `why`
   * says what is missing (no such offer, or how much capacity is left).
   */
  async matchingOffer(instrument: string, kind: unknown[]): Promise<{ id: bigint | null; why: string }> {
    const terms = kind[1] as { payoff: unknown[]; expiry_min: bigint; expiry_max: bigint; protect_qty: bigint; max_premium: bigint };
    const need = BigInt(terms.protect_qty);
    const [nOffers] = (await this.sim(d.options_market, "counts", [])).value as [bigint, bigint];
    const short: string[] = [];
    const now = BigInt(Math.floor(Date.now() / 1000));
    for (let id = BigInt(nOffers); id >= 1n; id--) {
      const o = (await this.sim(d.options_market, "offer", [u64(id)])).value as {
        status: string[]; instrument: string; payoff: unknown[]; expiry: bigint; valid_until: bigint; qty_total: bigint; qty_filled: bigint;
        premium_per_unit: bigint; unit_scale: bigint; designated_buyer?: string | null;
      };
      if (o.designated_buyer) continue; // reserved for one buyer on Stellar
      if (o.instrument !== instrument || json(o.payoff) !== json(terms.payoff) || o.expiry < terms.expiry_min || o.expiry > terms.expiry_max) continue;
      const left = BigInt(o.qty_total) - BigInt(o.qty_filled);
      if (o.status[0] !== "Open" || BigInt(o.valid_until) <= now) short.push(`#${id} ${o.status[0] === "Open" ? "expired" : o.status[0].toLowerCase()}`);
      else if (left < need) short.push(`#${id} has ${oz(left)} oz left`);
      else if ((need * BigInt(o.premium_per_unit) + BigInt(o.unit_scale) - 1n) / BigInt(o.unit_scale) > BigInt(terms.max_premium)) short.push(`#${id} costs more than the order's premium limit`);
      else return { id, why: "" };
    }
    return {
      id: null,
      why: short.length
        ? `protection offers with these terms cannot fill it (${short.join(", ")}; needs ${oz(need)} oz): a writer must open a new offer`
        : "no protection offer with these terms exists: a writer must open one",
    };
  }

  /**
   * Do the next step for one intent. Returns true once nothing is left to do
   * (final ACK sent, or an expired message-only intent that was never funded).
   * `acked` holds "<orderHex>:<status>" for ACKs already sent.
   */
  async advance(orderHex: string, acked: Set<string>, offerArg?: bigint): Promise<boolean> {
    const intent = await this.intent(orderHex);
    if (!intent) return false; // not delivered yet
    const now = BigInt(Math.floor(Date.now() / 1000));
    const status = (intent.status as string[])[0];

    if (status === "Delivered") {
      const oftFunded = Buffer.from(intent.funding_ref as Uint8Array).some((b) => b !== 0);
      if (oftFunded) return false; // lz_compose binds the OFT credit and opens the order
      if (now >= BigInt(intent.deadline as bigint)) return true; // never funded, nothing to refund on Stellar
      const f = await this.send(d.gateway, "fund_intent", [addr(this.kp.publicKey()), key(orderHex)]);
      crosschainEvidence(orderHex, { kind: "stellar_fund_intent", tx: f.hash, engine_order: String(f.value), funding: "pre-funded TESTUSD test escrow" });
    }

    let [ack, engineOrder] = await this.ackStatus(orderHex);
    if (ack === ACK.FUNDED) {
      const order = (await this.sim(d.order_engine, "order", [u64(engineOrder)])).value as { status: string[]; instrument: string; kind: unknown[]; deadline: bigint };
      // 60 s margin: the ledger clock trails wall time, and expire() rejects until the ledger passes the deadline
      if (now > BigInt(order.deadline) + 60n) {
        const e = await this.send(d.order_engine, "expire", [u64(engineOrder)]);
        crosschainEvidence(orderHex, { kind: "stellar_expire", tx: e.hash, engine_order: String(engineOrder), refunded_on_stellar: String(e.value) });
      } else {
        // a spot buy (kind "Buy") needs no protection offer; a Protected order needs a matching one
        const protectedOrder = order.kind[0] === "Protected";
        const m = !protectedOrder ? { id: 0n, why: "" } : offerArg !== undefined ? { id: offerArg, why: "" } : await this.matchingOffer(order.instrument, order.kind);
        const offerId = m.id;
        const offerArgVal = protectedOrder ? u64(offerId ?? 0n) : xdr.ScVal.scvVoid(); // Option<u64>
        if (offerId === null) {
          this.log(`order #${engineOrder}: waiting, ${m.why}. Retrying until the order's deadline, then it is refunded.`);
          return false;
        }
        // simulate every venue and execute on the one that delivers the most
        let best: { venue: string; received: bigint } | null = null;
        const why: string[] = [];
        for (const venue of VENUES) {
          try {
            const r = (await this.sim(d.order_engine, "execute", [u64(engineOrder), addr(d[venue]), offerArgVal])).value as Record<string, bigint>;
            if (!best || BigInt(r.received) > best.received) best = { venue, received: BigInt(r.received) };
          } catch (err) {
            why.push(`${venue}: ${(err as Error).message}`);
          }
        }
        if (!best) {
          this.log(`order #${engineOrder}: not executable yet (${why.join("; ")})`);
          return false;
        }
        const e = await this.send(d.order_engine, "execute", [u64(engineOrder), addr(d[best.venue]), offerArgVal]);
        const r = e.value as Record<string, bigint>;
        crosschainEvidence(orderHex, {
          kind: "stellar_execute", tx: e.hash, venue: best.venue, engine_order: String(engineOrder), order_kind: order.kind[0], offer_id: protectedOrder ? String(offerId) : null,
          spent: String(r.spent), received: String(r.received), option_position: String(r.option_position), premium: String(r.premium),
        });
      }
      [ack, engineOrder] = await this.ackStatus(orderHex);
    }

    if (ack !== ACK.EXECUTED && ack !== ACK.CANCELLED) return false;
    if (acked.has(`${orderHex}:${ack}`)) return true;
    const fee = (await this.sim(d.gateway, "quote_ack", [key(orderHex), xdr.ScVal.scvBytes(Buffer.alloc(0)), xdr.ScVal.scvBool(false)])).value as {
      native_fee: bigint;
      zro_fee: bigint;
    };
    const a = await this.send(d.gateway, "send_ack", [
      addr(this.kp.publicKey()),
      key(orderHex),
      xdr.ScVal.scvBytes(Buffer.alloc(0)),
      struct({ native_fee: i128(BigInt(fee.native_fee)), zro_fee: i128(BigInt(fee.zro_fee)) }),
    ]);
    acked.add(`${orderHex}:${ack}`);
    crosschainEvidence(orderHex, { kind: "stellar_send_ack", tx: a.hash, ack_status: ack, lz_fee_stroops: String(fee.native_fee) });
    return true;
  }
}

export const key = (orderHex: string) => xdr.ScVal.scvBytes(Buffer.from(orderHex, "hex"));
