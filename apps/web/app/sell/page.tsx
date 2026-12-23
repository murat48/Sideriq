"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Addr, Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, TxStatus, useAsync, useTx } from "@/components/ui";
import { limitMinOut, stopMinOut } from "@/lib/autosell";
import { D, VENUES } from "@/lib/config";
import { f7, fpx, rel, safeP7, S7 } from "@/lib/format";
import { allOffers, allOrders, ammQuote, spotPrice } from "@/lib/protocol";
import { addr, balance, enumVal, i128, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { useEvmWallet } from "@/lib/evm";
import { evmSpendLimit } from "@/lib/evmAccount";
import { ProductPicker, productById, useProduct } from "@/lib/products";
import { Chip, Choice, Line, Question } from "@/components/Choices";
import { DatePicker } from "@/components/DatePicker";
import { DEFAULT_LEVEL, LEVEL_NAMES, premiumOf } from "@/lib/guarantee";
import { secureOffer, useGuaranteeDate, useQuotes } from "@/lib/quotes";

type Dir = "falls" | "rises";
const CHIPS: Record<Dir, bigint[]> = { falls: [3n, 5n, 10n], rises: [5n, 10n, 20n] };
const plain = (v: bigint) => fpx(v).replace(/,/g, "");
const exact = (v: bigint) => f7(v, 7).replace(/,/g, "").replace(/\.?0+$/, "");
const day = (secs: number) => new Date(secs * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/**
 * Automatic sale: the tokens wait in the order engine's escrow and are sold when
 * the price is reached. "Falls to" is the engine's StopLoss (triggered by the
 * oracle reference price), "rises to" is a limit Sell (triggered by what a pool
 * really pays). An empty price is not used. With both prices the amount is split into
 * two orders, because each order locks its own tokens. scripts/ts/order-bot.ts executes them; `execute` is permissionless.
 */
export default function Sell() {
  const { product: P } = useProduct();
  const [way, setWay] = useState<"order" | "guarantee">("order");
  return (
    <>
      <PageHeader title={`Sell ${P.noun}`} sub="Set your price now. You do not have to watch the market." />
      <div className="mb-4 flex flex-wrap items-center gap-3"><ProductPicker /></div>
      <div className="mb-4 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="How to set the price">
        <Choice
          selected={way === "order"}
          onSelect={() => setWay("order")}
          title="Sell order"
          sub="Sold when your price is reached. In a sudden drop it can sell lower, or wait."
          side="free"
        />
        <Choice
          selected={way === "guarantee"}
          onSelect={() => setWay("guarantee")}
          title="Guaranteed price"
          sub={`Keep your ${P.noun}. If it is worth less on the date, you are paid the difference.`}
          side="has a cost"
        />
      </div>
      {way === "order" ? <SellOrders /> : <Guarantee key={P.id} />}
    </>
  );
}

function SellOrders() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const cancelTx = useTx();
  const ev = useEvmWallet();
  const { product: P } = useProduct();
  const [amount, setAmount] = useState("");
  const [prices, setPrices] = useState<Record<Dir, string>>({ falls: "", rises: "" });
  const [days, setDays] = useState(30);
  const [floor, setFloor] = useState("5");
  const [placed, setPlaced] = useState(0);

  const venues = VENUES.filter((v) => P.id === "TGOLD" || v.key !== "test_amm");
  const ref = useAsync(() => spotPrice(P.id).then((r) => ({ id: P.id, price: r.price })).catch(() => null), [P.id], 30_000);
  const spot = ref.data?.id === P.id ? ref.data.price : null;
  const bal = useAsync(async () => (w.actor ? { id: P.id, v: await balance(P.token, w.actor) } : null), [w.actor, P.id], 30_000);
  const have = bal.data?.id === P.id ? bal.data.v : null;
  const orders = useAsync(allOrders, [], 30_000);

  const setPrice = (d: Dir, v: string) => setPrices((p) => ({ ...p, [d]: v }));
  const at = (pct: bigint, d: Dir) => (spot ? plain((spot * (d === "falls" ? 100n - pct : 100n + pct)) / 100n) : "");
  useEffect(() => {
    setAmount("");
    setPrices({ falls: "", rises: "" });
  }, [P.id]);

  const qty = safeP7(amount);
  const floorBps = BigInt(Math.round(Math.min(50, Math.max(0, Number(floor) || 0)) * 100));
  const used = (["falls", "rises"] as const).filter((d) => prices[d].trim() !== "");
  const badPrice = used.find((d) => !((safeP7(prices[d]) ?? 0n) > 0n));
  const share = (i: number) => (!qty ? 0n : used.length < 2 ? qty : i === 0 ? qty / 2n : qty - qty / 2n);
  const legs = badPrice
    ? []
    : used.map((dir, i) => {
        const price = safeP7(prices[dir])!;
        const q = share(i);
        return { dir, price, qty: q, worth: (q * price) / S7, minOut: dir === "falls" ? stopMinOut(q, price, floorBps) : limitMinOut(q, price) };
      });
  const fall = legs.find((l) => l.dir === "falls");
  const rise = legs.find((l) => l.dir === "rises");
  const riseQty = rise?.qty ?? 0n;
  const pool = useAsync(async () => {
    if (riseQty <= 0n) return null;
    const out = await Promise.all(venues.map((v) => ammQuote(P.token, D.testusd, riseQty, v.adapter).catch(() => 0n)));
    return { qty: riseQty, out: out.reduce((a, b) => (b > a ? b : a), 0n) };
  }, [String(riseQty), P.id], 30_000);
  const cap = useAsync(async () => (w.actAs !== "wallet" && w.actor ? { lim: await evmSpendLimit(w.actor, P.token) } : null), [w.actAs, w.actor, P.id, placed]);

  const ok = !!qty && qty > 0n && legs.length > 0 && legs.every((l) => l.qty > 0n);
  const now = Math.floor(Date.now() / 1000);
  const lim = cap.data?.lim;
  const biggest = legs.reduce((a, l) => (l.qty > a ? l.qty : a), 0n);

  const problem = badPrice
    ? `"${prices[badPrice]}" is not a price.`
    : fall && spot && fall.price >= spot
      ? `${P.name} is at $${fpx(spot)} now, so "falls to $${fpx(fall.price)}" would sell right away. Choose a lower price.`
      : rise && spot && rise.price <= spot
        ? `${P.name} is at $${fpx(spot)} now, so "rises to $${fpx(rise.price)}" would sell right away. Choose a higher price.`
        : rise && pool.data?.qty === rise.qty && rise.qty > 0n && pool.data.out >= rise.minOut
          ? `The pools already pay $${fpx((pool.data.out * S7) / rise.qty)} now, so "rises to" would sell right away. Choose a higher price.`
          : !ok
            ? null
            : have !== null && qty > have
              ? `You have ${f7(have, P.qtyDp)} ${P.id} on this account.`
              : cap.data && !lim
                ? `Your account has no selling limit for ${P.id} yet, so it cannot sell it. Gold works.`
                : lim && biggest > lim.perTx
                  ? `Your account can sell at most ${f7(lim.perTx, P.qtyDp)} ${P.id} per order.`
                  : lim && lim.spentToday + qty > lim.perDay
                    ? `Your account can move ${f7(lim.perDay, P.qtyDp)} ${P.id} per day; ${f7(lim.spentToday, P.qtyDp)} is already used today.`
                    : null;

  async function place() {
    if (!ok || !w.actor || problem) return;
    const todo = legs;
    let sent = 0;
    setPlaced(0);
    const r = await tx.run(async (st) => {
      let last;
      for (const [i, l] of todo.entries()) {
        const kind = enumVal(l.dir === "falls" ? "StopLoss" : "Sell", i128(l.qty), i128(l.price), i128(l.minOut));
        const deadline = u64(Math.floor(Date.now() / 1000) + days * 86400);
        const step = todo.length > 1 ? `${i + 1}/${todo.length} ` : "";
        last = await act(D.order_engine, "create_order", [addr(w.actor!), addr(w.actor!), sym(P.id), kind, deadline], (m) => st(step + m));
        sent++;
      }
      return last!;
    });
    setPlaced(sent);
    if (r) {
      setAmount("");
      setPrices({ falls: "", rises: "" });
    } else if (sent > 0) {
      // the first order is on chain, the second is not: keep only what is still missing in the form
      setPrice(todo[0].dir, "");
      setAmount(exact(todo[1].qty));
    }
    orders.refresh();
    bal.refresh();
  }
  const cancel = (id: bigint) =>
    cancelTx.run((st) => act(D.order_engine, "cancel", [addr(w.actor!), u64(id)], st)).then(() => {
      orders.refresh();
      bal.refresh();
    });

  // orders that wait for a price; "sell now" orders live for minutes only
  const mine = (orders.data ?? [])
    .filter((o) => o.owner === w.actor && (o.kind[0] === "StopLoss" || o.kind[0] === "Sell") && Number(o.deadline) - Number(o.created_at) > 900)
    .toReversed();

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-[1fr_1.15fr] lg:items-start">
        <Card>
          <div className="space-y-7">
            <div>
              <div className="mb-3 flex items-baseline justify-between gap-3">
                <span className="text-base font-semibold text-fg">Sell when {P.noun}…</span>
                <span className="text-xs text-mute">{spot ? `Now $${fpx(spot)}` : ref.loading ? "Reading the price…" : "No live price right now"}</span>
              </div>
              <div className="grid gap-5 sm:grid-cols-2 sm:gap-3">
                {(
                  [
                    ["falls", "falls to", "Get out before it drops further."],
                    ["rises", "rises to", "Take the profit at your target."],
                  ] as const
                ).map(([d, title, text]) => (
                  <div key={d}>
                    <div className="mb-1 text-sm font-medium text-fg">{title}</div>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xl font-semibold text-mute">$</span>
                      <Input
                        aria-label={`Sell when it ${title}`}
                        value={prices[d]}
                        placeholder="not used"
                        onChange={(e) => setPrice(d, e.target.value)}
                        inputMode="decimal"
                        className="pl-8 !text-xl font-semibold placeholder:font-normal placeholder:text-mute/70"
                      />
                    </div>
                    <div className="mt-2 flex gap-1.5">
                      {CHIPS[d].map((c) => {
                        const v = at(c, d);
                        const on = !!v && prices[d] === v;
                        return (
                          <Chip key={String(c)} onClick={() => setPrice(d, on ? "" : v)} disabled={!spot} active={on}>
                            {d === "falls" ? "−" : "+"}
                            {String(c)}%
                          </Chip>
                        );
                      })}
                    </div>
                    <div className="mt-2 text-xs text-mute">{text}</div>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-sm text-mute">Fill in one or both. An empty price is not used.</p>
            </div>

            <div>
              <div className="mb-1 flex items-baseline justify-between gap-3">
                <span className="text-base font-semibold text-fg">How much?</span>
                {have !== null && <span className="text-xs text-mute">You have {f7(have, P.qtyDp)} {P.id}</span>}
              </div>
              <div className="relative">
                <Input aria-label="Amount" value={amount} placeholder="0" onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="pr-24 !text-2xl font-semibold" />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">{P.id}</span>
              </div>
              <div className="mt-2 flex gap-2">
                <Chip onClick={() => have && setAmount(exact(have / 2n))} disabled={!have}>Half</Chip>
                <Chip onClick={() => have && setAmount(exact(have))} disabled={!have}>All</Chip>
              </div>
            </div>

            <div>
              <div className="mb-2 text-base font-semibold text-fg">For how long?</div>
              <div className="flex gap-2">
                {([[1, "1 day"], [7, "1 week"], [30, "30 days"]] as const).map(([d, l]) => (
                  <Chip key={d} onClick={() => setDays(d)} active={days === d}>{l}</Chip>
                ))}
              </div>
            </div>
          </div>
          <Advanced title="Advanced settings & details">
            {used.includes("falls") && (
              <Field label={`Sell at most this far below the "falls to" price (%)`} hint="In a sudden drop the pools can pay less than your price. Below this floor the order waits instead of selling.">
                <Input value={floor} onChange={(e) => setFloor(e.target.value)} inputMode="decimal" />
              </Field>
            )}
            <p className="text-xs text-mute">
              &quot;Falls to&quot; follows the {P.source} reference price. That market is closed at weekends, so there is no sale then. &quot;Rises to&quot; follows
              what a pool really pays for your amount, so the pool fee is already covered.{" "}
              The SIDERIQ order bot checks every 20 seconds and sells on the pool that pays the most. If the bot is down, anyone can execute the order; the money can
              only go to you.
            </p>
          </Advanced>
        </Card>

        <div className="min-w-0 space-y-4">
          <Card title="Your order">
            {!ok ? (
              <p className="text-base text-mute">Enter a price and an amount to see what happens.</p>
            ) : (
              <>
                <div className="space-y-3">
                  {legs.map((l) => (
                    <p key={l.dir} className="text-lg text-fg">
                      If {P.noun} {l.dir === "falls" ? "falls to" : "rises to"} <strong className="tabular-nums">${fpx(l.price)}</strong>, {f7(l.qty, P.qtyDp)} {P.id} is sold for{" "}
                      {l.dir === "falls" ? "about" : "at least"} <strong className="tabular-nums">{f7(l.dir === "falls" ? l.worth : l.minOut)} TESTUSD</strong>
                      {l.dir === "falls" && <>, never for less than {f7(l.minOut)}</>}.
                    </p>
                  ))}
                </div>
                {legs.length > 1 && (
                  <p className="mt-3 rounded-md bg-well px-3 py-2.5 text-sm text-fg">
                    Your amount is split in half, one order for each price, and you sign twice. When one half is sold, the other keeps waiting until you cancel it.
                  </p>
                )}
                <div className="mt-4">
                  <Line k="Waits until" v={day(now + days * 86400)} />
                  <Line k="If the price is not reached" v={`Your ${P.id} comes back`} />
                </div>
                <p className="mt-3 text-sm text-mute">
                  There is no premium, but after a sale you no longer own that {P.noun}. To keep it and still be paid for a drop, choose the guaranteed price above.
                </p>
              </>
            )}
            {problem && <p className="mt-4 rounded-md bg-warn/10 px-3 py-2.5 text-sm text-warn">{problem}</p>}
            <div className="mt-5">
              {w.canAct ? (
                <Button onClick={place} disabled={!ok || !w.actor || !!problem || tx.busy || !spot}>
                  {tx.busy ? "Working…" : legs.length > 1 ? "Place both orders" : "Place order"}
                </Button>
              ) : ev.address && !ev.stellarDeployed ? (
                <p className="text-sm text-mute">
                  Your MetaMask has no Stellar account yet, so there is nothing to sell.{" "}
                  <Link href="/protected" className="font-medium text-accent hover:underline">Buy {P.noun} first</Link>.
                </p>
              ) : (
                <Button onClick={w.connect} disabled={w.connecting}>{w.connecting ? "Connecting…" : "Connect wallet to continue"}</Button>
              )}
            </div>
            <TxStatus s={tx} />
            {placed > 0 && !tx.busy && (
              <p className="mt-2 text-sm text-ok">
                {tx.error ? "The first order was placed. The second was not; you can try it again." : `${placed > 1 ? "Both orders" : "Order"} placed. You can close this page.`}
              </p>
            )}
          </Card>

          <Card title="Your automatic sales">
            {!w.actor ? (
              <Empty>Connect a wallet to see your orders.</Empty>
            ) : !orders.data ? (
              <p className="text-sm text-mute">{orders.error ?? "Loading…"}</p>
            ) : mine.length === 0 ? (
              <Empty>None yet.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {mine.map((o) => {
                  const p = productById(o.instrument);
                  const open = o.status[0] === "Open";
                  return (
                    <li key={String(o.id)} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="font-medium text-fg">
                          {f7(o.escrow_amount, p?.qtyDp ?? 4)} {o.instrument} {o.kind[0] === "StopLoss" ? "if it falls to" : "if it rises to"} ${fpx(o.kind[2] as bigint)}
                        </div>
                        <div className="mt-0.5 text-sm text-mute">
                          {o.result ? `Sold for ${f7(o.result.received)} TESTUSD` : open ? `Waiting · ends ${rel(o.deadline)}` : `${o.status[0]} · ${o.instrument} returned`}
                        </div>
                      </div>
                      {open ? (
                        <Button kind="ghost" onClick={() => cancel(o.id)} disabled={cancelTx.busy}>Cancel</Button>
                      ) : (
                        <Badge tone={o.result ? "ok" : "mute"}>{o.result ? "Sold" : o.status[0]}</Badge>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <TxStatus s={cancelTx} />
          </Card>
        </div>
      </div>
    </>
  );
}

/** Buys a put for tokens the user already holds: they stay in the wallet, the difference is paid at expiry. */
function Guarantee() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const { product: P } = useProduct();
  const [amount, setAmount] = useState("");
  const [level, setLevel] = useState(DEFAULT_LEVEL);
  const until = useGuaranteeDate();
  const [done, setDone] = useState<{ hash: string; text: string } | null>(null);
  const offers = useAsync(allOffers, [], 30_000);
  const ref = useAsync(() => spotPrice(P.id).then((r) => r.price).catch(() => null), [], 30_000);
  const bal = useAsync(async () => (w.actor ? { have: await balance(P.token, w.actor), usd: await balance(D.testusd, w.actor) } : null), [w.actor], 30_000);
  const qty = safeP7(amount);
  const ok = !!qty && qty > 0n;
  const quotes = useQuotes({ product: P.id, expiry: until.expiry, offers: offers.data, spot: ref.data, need: qty ?? 0n });
  const { levels } = quotes;
  const offer = levels[level];
  const cost = offer && ok ? premiumOf(offer, qty) : null;
  // one guarantee locks at most 10,000 TESTUSD; a standing offer has what is left of it
  const most = levels.reduce((a, o) => {
    const q = !o ? 0n : o.offer ? o.offer.qty_total - o.offer.qty_filled : (10_000n * S7 * S7) / o.payoff[1];
    return q > a ? q : a;
  }, 0n);

  async function buy() {
    if (!offer || !ok || !w.actor || cost === null) return;
    const text = `On ${day(Number(offer.expiry))} your ${f7(qty, P.qtyDp)} ${P.id} is worth at least $${f7((qty * offer.payoff[1]) / S7)}.`;
    const r = await tx.run(async (st) => {
      const id = await secureOffer(P.id, offer, qty, w.actor, st);
      return act(D.options_market, "fill_offer", [addr(w.actor!), addr(w.actor!), u64(id), i128(qty), i128(cost)], st);
    });
    if (!r) return;
    setDone({ hash: r.hash, text });
    setAmount("");
    offers.refresh();
    bal.refresh();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_1.15fr] lg:items-start">
      <Card>
        <div className="space-y-7">
          <Question label="How much?" note={bal.data ? `You have ${f7(bal.data.have, P.qtyDp)} ${P.id}` : undefined}>
            <div className="relative">
              <Input aria-label="Amount" value={amount} placeholder="0" onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="pr-24 !text-2xl font-semibold" />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">{P.id}</span>
            </div>
            <div className="mt-2 flex gap-2">
              <Chip onClick={() => bal.data && setAmount(exact(bal.data.have / 2n))} disabled={!bal.data?.have}>Half</Chip>
              <Chip onClick={() => bal.data && setAmount(exact(bal.data.have))} disabled={!bal.data?.have}>All</Chip>
            </div>
          </Question>
          <Question label="At least how much should it be worth?" note={ref.data ? `Now $${fpx(ref.data)}` : undefined}>
            <div className="space-y-2" role="radiogroup" aria-label="Guaranteed price">
              {levels.some(Boolean) ? (
                levels.map((o, i) =>
                  o ? (
                    <Choice
                      key={LEVEL_NAMES[i]}
                      selected={level === i}
                      onSelect={() => setLevel(i)}
                      title={`$${fpx(o.payoff[1])} per ${P.unit}`}
                      sub={`Guaranteed on ${day(Number(o.expiry))}`}
                      side={<>costs<br /><strong>${ok ? f7(premiumOf(o, qty)) : `${fpx(o.premium_per_unit)} per ${P.unit}`}</strong></>}
                    />
                  ) : null,
                )
              ) : (
                <Empty>{offers.loading || quotes.loading ? "Loading…" : ok ? "No single offer covers this amount. Try a smaller one." : "No guaranteed price is on sale right now."}</Empty>
              )}
            </div>
          </Question>
          <DatePicker d={until} any={quotes.any} shown={offer?.expiry ?? null} />
        </div>
        <Advanced title="Details">
          {offer && (
            <div className="text-sm">
              <Line k="Offer" v={offer.offer ? <>#{String(offer.offer.id)} · <Addr a={offer.offer.writer} /></> : "opened by the SIDERIQ demo writer when you buy"} />
              <Line k="Type" v={`Put ${fpx(offer.payoff[1])}, cash-settled`} />
              <Line k="Left on sale" v={`up to ${f7(most, P.qtyDp)} ${P.id}`} />
              <Line k="Price source" v={P.source} />
            </div>
          )}
          <p className="text-xs text-mute">
            The seller locked the full payout before you buy. The price is checked once, on the date. If no valid price exists then, the guarantee is cancelled and its cost is refunded.
          </p>
        </Advanced>
      </Card>
      <Card title="What happens">
        {offer && ok && cost !== null ? (
          <>
            <p className="text-lg text-fg">
              On {day(Number(offer.expiry))}, your {f7(qty, P.qtyDp)} {P.id} is worth <strong>at least ${f7((qty * offer.payoff[1]) / S7)}</strong>.
            </p>
            <div className="mt-4">
              <Line k="Cost, once" v={`${f7(cost)} TESTUSD`} />
              <Line k={`If ${P.noun} is at $${fpx((offer.payoff[1] * 9n) / 10n)}`} v={`you are paid ${f7((qty * (offer.payoff[1] / 10n)) / S7)}`} />
              <Line k={`If ${P.noun} is above $${fpx(offer.payoff[1])}`} v="no payment, the gain is yours" />
            </div>
            <p className="mt-3 text-sm text-mute">Your {P.id} is not locked and is not sold: you can still sell it whenever you want.</p>
            {bal.data && bal.data.have < qty && (
              <p className="mt-4 rounded-md bg-warn/10 px-3 py-2.5 text-sm text-warn">You have {f7(bal.data.have, P.qtyDp)} {P.id}. The guarantee only makes sense for {P.noun} you own.</p>
            )}
            {bal.data && bal.data.usd < cost && <p className="mt-4 text-sm text-warn">You have {f7(bal.data.usd)} TESTUSD, not enough for the cost.</p>}
          </>
        ) : (
          <p className="text-base text-mute">Enter an amount to see the price{most > 0n ? ` (up to ${f7(most, P.qtyDp)} ${P.id} per purchase)` : ""}.</p>
        )}
        <div className="mt-5">
          {w.canAct ? (
            <Button onClick={buy} disabled={!offer || !ok || cost === null || tx.busy || !bal.data || bal.data.usd < cost || bal.data.have < qty}>
              {tx.busy ? "Working…" : cost !== null ? `Guarantee it for $${f7(cost)}` : "Guarantee the price"}
            </Button>
          ) : (
            <Button onClick={w.connect} disabled={w.connecting}>{w.connecting ? "Connecting…" : "Connect wallet to continue"}</Button>
          )}
        </div>
        <TxStatus s={tx} />
        {done && !tx.busy && !tx.error && (
          <p className="mt-2 text-sm text-ok">{done.text} <Link href="/portfolio" className="font-medium underline">See my gold</Link></p>
        )}
      </Card>
    </div>
  );
}
