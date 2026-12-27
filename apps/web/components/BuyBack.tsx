"use client";
import { useState } from "react";
import Link from "next/link";
import { Button, TxStatus, useAsync, useTx } from "./ui";
import { useDollarRoom } from "./AmountHelp";
import { TopUp } from "./TopUp";
import { useAct } from "@/lib/act";
import { D, VENUES } from "@/lib/config";
import { S7, f7, fpx, usd2 } from "@/lib/format";
import { worth, type Deal } from "@/lib/gains";
import { PRODUCTS } from "@/lib/products";
import { ammQuote, type ExecResult, type Order } from "@/lib/protocol";
import { addr, enumVal, i128, none, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

const WEEK = 7 * 86400;

/** Whether a finished deal left the owner with less gold, or with dollars for more, and they have not acted on it. */
export function canBuyBack(g: Deal, who: string, orders: (Order & { result: ExecResult | null })[]): boolean {
  if (g.owner !== who || g.status[0] !== "Settled" || g.to_owner + g.to_seller === 0n || Date.now() / 1000 - Number(g.terms.expiry) > WEEK) return false;
  return !orders.some((o) => {
    if (o.owner !== who || o.instrument !== g.terms.instrument || o.kind[0] !== "Buy" || o.created_at < g.terms.expiry) return false;
    if (o.status[0] === "Open") return g.to_seller > 0n ? o.kind[3] === g.to_seller : o.escrow_amount === g.to_owner; // still waiting for the price
    if (o.status[0] !== "Executed" || !o.result) return false;
    return g.to_seller > 0n ? o.result.received >= g.to_seller : o.result.spent === g.to_owner;
  });
}

/** After a shared gain: the owner buys the missing part of their gold with dollars, or more gold with the dollars received. */
export function BuyBack({ g, usd, onDone }: { g: Deal; usd: bigint; onDone: () => void }) {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const P = PRODUCTS.find((p) => p.id === g.terms.instrument)!;
  const dollars = useDollarRoom(usd);
  const [done, setDone] = useState(false);
  const [waiting, setWaiting] = useState(false); // the order is placed, but the price moved before it was filled
  const short = g.to_seller > 0n; // gold went to the other side
  const dp = Math.max(P.qtyDp, 4);

  const best = async () => {
    const venues = VENUES.filter((v) => P.id === "TGOLD" || v.key !== "test_amm");
    const all = await Promise.all(venues.map(async (v) => {
      const quote = (a: bigint) => ammQuote(D.testusd, P.token, a, v.adapter);
      try {
        let pay = short ? worth(g.to_seller, g.settle_price) + 1n : g.to_owner;
        let out = await quote(pay);
        // a pool takes a fee and its price differs a little: scale up until the whole missing part comes out, with 0.5% to spare
        for (let i = 0; short && out > 0n && i < 3 && out * 1_000n < g.to_seller * 1_005n; i++) {
          pay = (pay * g.to_seller * 1_006n) / (out * 1_000n) + 1n;
          out = await quote(pay);
        }
        return out > 0n && (!short || out >= g.to_seller) ? { adapter: v.adapter, pay, out } : null;
      } catch {
        return null;
      }
    }));
    // most gold per dollar
    return all.filter((x) => x !== null).sort((a, b) => Number(b.out * a.pay - a.out * b.pay))[0] ?? null;
  };
  const q = useAsync(best, [String(g.id)], 15_000);
  const b = q.data;
  const poor = !!b && usd < b.pay;
  const tooMuch = !!b && dollars.limit !== null && dollars.limit < b.pay;
  const step = 10n ** BigInt(7 - dp);
  const left = ((g.terms.qty - g.to_seller) / step) * step; // cut as it is shown, so that the two parts add up
  const whole = `${f7(g.terms.qty, dp)} ${P.unit}`;

  async function buy() {
    if (!b || !w.actor) return;
    const who = w.actor;
    const r = await tx.run(async (st) => {
      const now = await best(); // the shown quote can be 15 seconds old
      if (!now) throw new Error("No price right now. Please try again.");
      if (now.pay * 100n > b.pay * 101n) throw new Error("The price just moved. Please look at the new amount and try again.");
      const min = short ? g.to_seller : (now.out * (P.fixture ? 97n : 99n)) / 100n; // the simulated price moves faster than a market
      const limit = (now.pay * S7) / min + 1n;
      const made = await act(D.order_engine, "create_order", [addr(who), addr(who), sym(P.id), enumVal("Buy", i128(now.pay), i128(limit), i128(min)), u64(Math.floor(Date.now() / 1000) + 600)], (m) => st("1/2 " + m));
      try {
        return await act(D.order_engine, "execute", [u64(BigInt(made.value as bigint)), addr(now.adapter), none()], (m) => st("2/2 " + m), false);
      } catch {
        setWaiting(true);
        onDone();
        throw new Error("Not bought yet: the price may have moved. Your order waits for up to 10 minutes. If it is not filled, your dollars come back. You can cancel it under Running now.");
      }
    });
    if (r) {
      setDone(true);
      onDone();
    }
  }

  return (
    <section aria-label="Your gold after the deal" className="mb-4 rounded-xl bg-slab p-5 text-paper sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-xl">
          <h2 className="text-lg font-semibold">{P.name} went from ${fpx(g.start_price)} to ${fpx(g.settle_price)}</h2>
          <p className="mt-1 text-base">
            {short
              ? <>The other side&apos;s share was {f7(g.terms.qty - left, dp)} {P.unit}, so you have {f7(left, dp)} {P.unit} of your {whole}. It is worth ${usd2(worth(g.terms.qty - g.to_seller, g.settle_price))}; you started with ${usd2(worth(g.terms.qty, g.start_price))}.</>
              : <>You still have all {whole}, and the other side paid you ${usd2(g.to_owner)}.{b && ` That buys about ${f7(b.out, dp)} ${P.unit} more.`}</>}
          </p>
        </div>
        {!done && !waiting && (
          <Button onClick={buy} disabled={!b || poor || tooMuch || tx.busy}>
            {!b ? (q.data === null && !q.loading ? "No price right now" : "Loading…") : short ? `Pay $${usd2(b.pay)}, have ${whole} again` : `Buy ${f7(b.out, dp)} ${P.unit} with it`}
          </Button>
        )}
      </div>
      {!done && !waiting && <p className="mt-3 text-sm text-slab-mute">Optional. It buys at today&apos;s price from a test pool, whose fee is included. {tooMuch ? `Your account can send at most $${f7(dollars.limit)} now. ` : ""}<Link href="/sell" className="underline">Or sell</Link></p>}
      {done && <p className="mt-3 text-base text-guard">{short ? `Done. You have your ${whole} again.` : "Done. You have more gold than before."}</p>}
      <TopUp actor={w.actor} short={poor && !tooMuch} onSent={onDone} />
      <TxStatus s={tx} />
    </section>
  );
}
