"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Addr, Advanced, Badge, Button, Card, Empty, PageHeader, TxLink, TxStatus, useAsync, useTx } from "@/components/ui";
import { D } from "@/lib/config";
import { f7, fpx, payoffLabel, rel, ts } from "@/lib/format";
import { PlanCard, STOPPED } from "@/components/PlanCard";
import { allOffers, allOrders, allPositions, credit, plansOf, spotPrice, switchesOf, type Position } from "@/lib/protocol";
import { allDeals, isEven, gainCredits, type Deal } from "@/lib/gains";
import { addr, balance, tryRead, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { BuyBack, canBuyBack } from "@/components/BuyBack";
import { EvmWithdraw } from "@/components/EvmWithdraw";
import { FixtureBadge, Ingot, PRODUCTS } from "@/lib/products";

/** One thing that is running or waiting: what it does, when, and the button that ends it. */
function Row({ title, sub, action, children }: { title: ReactNode; sub: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="py-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium tabular-nums text-fg">{title}</div>
          <div className="mt-0.5 text-sm tabular-nums text-mute">{sub}</div>
        </div>
        {action}
      </div>
      {children && (
        <details className="mt-1 text-sm">
          <summary className="cursor-pointer font-medium text-accent">Details</summary>
          <div className="divide-y divide-line">{children}</div>
        </details>
      )}
    </div>
  );
}

export default function Portfolio() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const [stopped, setStopped] = useState<string | null>(null); // the transaction that stopped a plan here
  const who = w.actor;
  const data = useAsync(async () => {
    if (!who) return null;
    const [usd, held, cr, positions, offers, prices, orders, plans, switches, allGains] = await Promise.all([
      balance(D.testusd, who),
      Promise.all(PRODUCTS.map(async (p) => [p.id, await balance(p.token, who)] as const)),
      credit(who),
      allPositions(),
      allOffers(),
      Promise.all(PRODUCTS.map(async (p) => [p.id, await spotPrice(p.id).then((x) => x.price).catch(() => null)] as const)),
      allOrders(),
      plansOf(who),
      D.auto_switch ? switchesOf(who) : [],
      allDeals(),
    ]);
    const deals = allGains.filter((g) => g.seller === who || g.owner === who).reverse();
    const bal: Record<string, bigint> = Object.fromEntries(held);
    const mine = positions.filter((p) => p.owner === who || p.writer === who).reverse();
    const settleAfter = await Promise.all(
      mine.filter((p) => p.status[0] === "Open").map(async (p) => [String(p.id), await tryRead<bigint>(D.options_market, "settle_after", [u64(p.id)])] as const),
    );
    return { deals, gains: await gainCredits(who, deals), usd, bal, plans, switches: switches.filter((o) => o.status[0] === "Open"), waiting: orders.filter((o) => o.owner === who && o.status[0] === "Open"), after: deals.find((g) => canBuyBack(g, who, orders)) ?? null, px: Object.fromEntries(prices) as Record<string, bigint | null>, cr, mine, offers: offers.filter((o) => o.writer === who).reverse(), settleAfter: Object.fromEntries(settleAfter) };
  }, [who], 30_000);

  // stays on screen after the purchase, so that its result can be read
  const [offered, setOffered] = useState<Deal | null>(null);
  const after = data.data?.after;
  useEffect(() => { if (after) setOffered(after); }, [after]);
  useEffect(() => setOffered(null), [who]);

  // one button: settle first if nobody has, then pay out everything this account is owed
  const collect = (id?: bigint) =>
    tx.run(async (st) => {
      const s = id !== undefined ? await act(D.options_market, "settle", [u64(id)], (m) => st("Checking the price: " + m), false) : null;
      const due = await credit(who!);
      if (due <= 0n && s) return s;
      return act(D.options_market, "claim", [addr(who!)], (m) => st("Paying you: " + m), false);
    }).then(() => data.refresh());
  // the same for a shared gain, which can owe both dollars and the asset
  const collectGain = (d?: Deal) =>
    tx.run(async (st) => {
      let last = d ? await act(D.gain_share, "settle", [u64(d.id)], (m) => st("Checking the price: " + m), false) : null;
      for (const c of await gainCredits(who!, d ? [{ ...d, status: ["Settled"] }] : (data.data?.deals ?? [])))
        last = await act(D.gain_share, "claim", [addr(who!), addr(c.token)], (m) => st(`Paying you ${c.symbol}: ` + m), false);
      if (!last) throw new Error("This was already paid to you.");
      return last;
    }).then(() => data.refresh());
  const cancelGain = (id: bigint) => tx.run((st) => act(D.gain_share, "cancel", [addr(who!), u64(id)], st)).then(() => data.refresh());
  const settle = (id: bigint) => tx.run((st) => act(D.options_market, "settle", [u64(id)], st, false)).then(() => data.refresh());
  const cancelOrder = (id: bigint) => tx.run((st) => act(D.order_engine, "cancel", [addr(who!), u64(id)], st)).then(() => data.refresh());
  const cancelSwitch = (contract: string, id: bigint) => tx.run((st) => act(contract, "cancel", [u64(id)], st)).then(() => data.refresh());
  const cancelOffer = (id: bigint) => tx.run((st) => act(D.options_market, "cancel_offer", [addr(who!), u64(id)], st)).then(() => data.refresh());

  if (!who)
    return (
      <>
        <PageHeader title="My gold" sub="What you own, what is running, and what is waiting to be paid to you." />
        <Empty>
          <p className="mb-4">Connect a wallet to see your gold.</p>
          <Button onClick={w.connect} disabled={w.connecting}>{w.connecting ? "Connecting…" : "Connect wallet"}</Button>
        </Empty>
      </>
    );
  const d = data.data;
  const shown = offered ?? d?.after ?? null;
  const nowS = Math.floor(Date.now() / 1000);
  const running = (d?.plans ?? []).filter((p) => p.status[0] === "Active");
  const ended = (d?.plans ?? []).filter((p) => p.status[0] !== "Active" && p.buys.length > 0);
  const bought = d?.mine.filter((p) => p.owner === who) ?? [];
  const isReady = (p: Position) => p.status[0] === "Open" && !!d?.settleAfter[String(p.id)] && nowS >= Number(d.settleAfter[String(p.id)]);
  const ready = bought.filter(isReady);
  const guarded = bought.filter((p) => p.status[0] === "Open" && !isReady(p)).sort((a, b) => Number(a.expiry - b.expiry));
  const past = bought.filter((p) => p.status[0] !== "Open");
  // a plan's take-profit orders are one row together; orders the user placed get a row each
  const idsOf = (moves: boolean) => new Set((d?.plans ?? []).filter((p) => !!p.terms.then_buy === moves).flatMap((p) => p.buys.map((b) => String(b.order))));
  const [fromPlans, movesOfPlans] = [idsOf(false), idsOf(true)]; // the two contracts number their orders separately
  const isPlanMove = (o: { contract: string; id: bigint }) => o.contract === D.auto_switch && movesOfPlans.has(String(o.id));
  const planMoves = d?.switches.filter(isPlanMove) ?? [];
  const ownMoves = d?.switches.filter((o) => !isPlanMove(o)) ?? [];
  const planSales = d?.waiting.filter((o) => fromPlans.has(String(o.id))) ?? [];
  const ownOrders = d?.waiting.filter((o) => !fromPlans.has(String(o.id))) ?? [];
  const selling = (d?.mine ?? []).filter((p) => p.writer === who && p.status[0] === "Open");
  const openOffers = d?.offers.filter((o) => o.status[0] === "Open") ?? [];
  const gainsNow = (d?.deals ?? []).filter((g) => g.status[0] === "Active" || g.status[0] === "Open");
  const gainsPast = (d?.deals ?? []).filter((g) => g.status[0] === "Settled" || g.status[0] === "Voided");
  const locked = selling.reduce((a, p) => a + p.collateral, 0n) + openOffers.reduce((a, o) => a + o.collateral_total - o.collateral_assigned, 0n);
  const nothing = running.length + (d?.waiting.length ?? 0) + (d?.switches.length ?? 0) + guarded.length + ready.length + gainsNow.length === 0 && locked === 0n;
  const when = (t: bigint) => new Date(Number(t) * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

  // everything this account has: in the account, waiting in orders, and not yet spent by plans
  const isSale = (o: { kind: readonly unknown[] }) => o.kind[0] === "StopLoss" || o.kind[0] === "Sell";
  const inOrders = (id: string) =>
    (d?.waiting ?? []).filter((o) => isSale(o) && o.instrument === id).reduce((a, o) => a + o.escrow_amount, 0n) +
    (d?.switches ?? []).filter((o) => o.terms.from === id).reduce((a, o) => a + o.terms.amount, 0n) +
    gainsNow.filter((g) => g.owner === who && g.terms.instrument === id).reduce((a, g) => a + g.terms.qty, 0n);
  const usdWaiting = running.reduce((a, p) => a + p.remaining, 0n) + (d?.waiting ?? []).filter((o) => !isSale(o)).reduce((a, o) => a + o.escrow_amount, 0n);
  const held = PRODUCTS.map((p) => {
    const waiting = inOrders(p.id);
    const qty = (d?.bal[p.id] ?? 0n) + waiting;
    const px = d?.px[p.id];
    return { p, qty, waiting, worth: px ? (qty * px) / 10_000_000n : null };
  }).filter((x) => x.qty > 0n);
  const unpriced = held.filter((x) => x.worth === null && !x.p.fixture).map((x) => x.p.name.toLowerCase());
  const total = held.reduce((a, x) => a + (x.p.fixture ? 0n : (x.worth ?? 0n)), (d?.usd ?? 0n) + usdWaiting);

  const moveRow = (o: NonNullable<typeof d>["switches"][number]) => (
    <Row
      key={`${o.contract}${o.id}`}
      title={`Turns ${f7(o.terms.amount, PRODUCTS.find((x) => x.id === o.terms.from)?.qtyDp ?? 4)} ${o.terms.from} into ${o.terms.to} if it ${o.terms.above ? "rises" : "falls"} to $${fpx(o.terms.trigger)}`}
      sub={`Waiting for the price · ends ${rel(o.terms.deadline)}`}
      action={<Button kind="ghost" onClick={() => cancelSwitch(o.contract, o.id)} disabled={tx.busy}>Cancel</Button>}
    />
  );
  const orderRow = (o: NonNullable<typeof d>["waiting"][number]) => {
    const p = PRODUCTS.find((x) => x.id === o.instrument);
    return (
      <Row
        key={`o${o.id}`}
        title={isSale(o) ? `Sells ${f7(o.escrow_amount, p?.qtyDp ?? 4)} ${o.instrument} if it ${o.kind[0] === "Sell" ? "rises" : "falls"} to $${fpx(o.kind[2] as bigint)}` : `Buys ${o.instrument} with $${f7(o.escrow_amount)}`}
        sub={`Waiting for the price · ends ${rel(o.deadline)}`}
        action={<Button kind="ghost" onClick={() => cancelOrder(o.id)} disabled={tx.busy}>Cancel</Button>}
      />
    );
  };
  const guaranteeRow = (p: Position) => {
    const pr = PRODUCTS.find((x) => x.id === p.instrument);
    const st = p.status[0];
    return (
      <Row
        key={`g${p.id}`}
        title={`${f7(p.qty, pr?.qtyDp ?? 4)} ${p.instrument} at $${fpx(p.payoff[1])}${p.payoff[0] === "PutSpread" ? ` (covered down to $${fpx(p.payoff[2])})` : ""}`}
        sub={
          st === "Settled" ? `The price was $${fpx(p.settle_price)}. ${p.buyer_payout > 0n ? `Payment: $${f7(p.buyer_payout)}.` : "No payment was needed."}`
            : st === "Voided" ? `No valid price that day. $${f7(p.buyer_payout)} refunded.`
              : isReady(p) ? "The date has passed. This is settled and paid to you automatically; you can also do it now."
                : nowS >= Number(p.expiry) ? "The date has passed. The result comes within about 10 minutes."
                  : `Counts on ${when(p.expiry)} (${rel(p.expiry)})`
        }
        action={isReady(p) ? <Button onClick={() => collect(p.id)} disabled={tx.busy}>Get result</Button> : undefined}
      />
    );
  };

  const gainRow = (g: Deal) => {
    const t = g.terms;
    const dp = PRODUCTS.find((x) => x.id === t.instrument)?.qtyDp ?? 4;
    const owns = g.owner === who;
    const st = g.status[0];
    // the contract settles after two resolutions of its slowest price source
    const due = Number(t.expiry) + 2 * Math.max(...g.oracle.feeds.map((f) => f.resolution));
    return (
      <Row
        key={`s${g.id}`}
        title={st === "Open" ? `${f7(t.qty, dp)} ${t.instrument}, waiting for somebody to take it` : isEven(t) ? `${f7(t.qty, dp)} ${t.instrument}${owns ? "" : " of somebody else"}, half and half from $${fpx(g.start_price)}` : owns ? `${f7(t.qty, dp)} ${t.instrument} with your loss limited at $${fpx(g.floor)}` : `You cover ${f7(t.qty, dp)} ${t.instrument} below $${fpx(g.floor)}`}
        sub={
          st === "Settled"
            ? `The price was $${fpx(g.settle_price)}. ${g.to_owner > 0n ? `${owns ? "You received" : "You paid"} $${f7(g.to_owner)}.` : g.to_seller > 0n ? `${owns ? "The seller received" : "You earned"} ${f7(g.to_seller, 7)} ${t.instrument}, worth $${f7((g.to_seller * g.settle_price) / 10_000_000n)}.` : "Nobody owed anything."}`
            : st === "Voided" ? "No valid price that day. Both sides got back what they locked."
              : st === "Open" ? nowS >= Number(t.valid_until) ? `Nobody took it in time. Take back your ${t.instrument}.` : `${isEven(t) ? "All gains and losses half and half" : `You lose at most ${t.loss_bps / 100}%`} · until ${when(t.expiry)}`
                : nowS >= due ? "The date has passed. This is settled and paid automatically; you can also do it now."
                  : nowS >= Number(t.expiry) ? "The date has passed. The result comes within about 10 minutes."
                    : `Counts on ${when(t.expiry)} (${rel(t.expiry)}) · ${isEven(t) ? "every gain and loss is shared equally" : `${owns ? "the other side gets" : "you get"} half of a gain above $${fpx(g.gain_from)}`}${owns ? "" : ` · $${f7(g.locked)} locked`}`
        }
        action={st === "Open" ? <Button kind="ghost" onClick={() => cancelGain(g.id)} disabled={tx.busy}>Take it back</Button> : st === "Active" && nowS >= due ? <Button onClick={() => collectGain(g)} disabled={tx.busy}>Get result</Button> : undefined}
      />
    );
  };

  return (
    <>
      <PageHeader title="My gold" sub={<span className="flex flex-wrap items-center gap-2">Account <Addr a={who} n={6} />{w.actAs === "smart" && <Badge tone="ok">protected with ML-DSA</Badge>}{w.actAs === "evm" && <Badge tone="ok">controlled by your Ethereum wallet</Badge>}</span>} />
      {d && d.cr > 0n && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-slab p-5 text-paper sm:p-6">
          <div>
            <div className="display text-3xl tabular-nums text-guard">${f7(d.cr)}</div>
            <div className="mt-1 text-sm">is waiting for you from the options market</div>
          </div>
          <Button onClick={() => collect()} disabled={tx.busy}>Get paid</Button>
        </div>
      )}
      {d && d.gains.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-slab p-5 text-paper sm:p-6">
          <div>
            <div className="display text-3xl tabular-nums text-guard">{d.gains.map((c) => (c.symbol === "TESTUSD" ? `$${f7(c.amount)}` : `${f7(c.amount, 4)} ${c.symbol}`)).join(" + ")}</div>
            <div className="mt-1 text-sm">is waiting for you from a shared gain. It is sent automatically; you can also take it now.</div>
          </div>
          <Button onClick={() => collectGain()} disabled={tx.busy}>Get paid</Button>
        </div>
      )}
      {shown && d && <BuyBack key={String(shown.id)} g={shown} usd={d.usd} onDone={data.refresh} />}
      <div className="grid gap-4 lg:grid-cols-5 lg:items-start">
        <Card title="What you have" className="lg:col-span-2">
          {!d ? <p className="text-sm text-mute">{data.error ?? "Loading…"}</p> : (
            <>
              <div className="display text-4xl tabular-nums text-fg">${f7(total)}</div>
              {unpriced.length > 0 && <p className="mt-1 text-sm text-warn">Without your {unpriced.join(" and ")}: no live price right now.</p>}
              {held.some((x) => x.p.fixture) && <p className="mt-1 text-sm text-mute">Demo gold is not counted: its price is simulated.</p>}
              <ul className="mt-4 divide-y divide-line border-t border-line">
                {held.map(({ p, qty, waiting, worth }) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-3">
                    <span className="flex items-center font-medium text-fg"><Ingot color={p.tint} />{p.name}{p.fixture && <>&nbsp;<FixtureBadge /></>}</span>
                    <span className="text-right tabular-nums">
                      <span className="block font-medium text-fg">{worth === null ? "no live price" : `$${f7(worth)}`}</span>
                      <span className="block text-sm text-mute">{f7(qty, p.qtyDp)} {p.id}</span>
                      {waiting > 0n && <span className="block text-sm text-mute">{waiting === qty ? "all" : f7(waiting, p.qtyDp)} locked or waiting in orders</span>}
                    </span>
                  </li>
                ))}
                <li className="flex items-center justify-between gap-3 py-3">
                  <span className="font-medium text-fg">Test dollars</span>
                  <span className="text-right tabular-nums">
                    <span className="block font-medium text-fg">${f7(d.usd + usdWaiting)}</span>
                    {usdWaiting > 0n && <span className="block text-sm text-mute">${f7(usdWaiting)} of it in plans and orders</span>}
                  </span>
                </li>
              </ul>
            </>
          )}
        </Card>
        <Card title="Running now" className="lg:col-span-3">
          {!d ? <p className="text-sm text-mute">{data.error ? "Could not be loaded." : "Loading…"}</p> : nothing ? (
            <div className="text-sm text-mute">
              <p>Nothing is running. No plan is buying and no order is waiting.</p>
              <div className="mt-3 flex gap-5 font-semibold">
                <Link href="/protected" className="text-accent hover:underline">Start a daily plan</Link>
                <Link href="/sell" className="text-accent hover:underline">Set a selling price</Link>
              </div>
            </div>
          ) : (
            <div className="-my-4 divide-y divide-line">
              {ready.map(guaranteeRow)}
              {gainsNow.map(gainRow)}
              {running.map((p) => <PlanCard key={`${p.contract}${p.id}`} plan={p} compact onChange={() => data.refresh()} onStopped={setStopped} />)}
              {ownMoves.map(moveRow)}
              {planMoves.length > 0 && (
                <Row title={`${planMoves.length} purchase${planMoves.length === 1 ? "" : "s"} from your plans will be sold at your target and turned into ${[...new Set(planMoves.map((o) => o.terms.to))].join(", ")}`} sub="Waiting for the price">
                  {planMoves.map(moveRow)}
                </Row>
              )}
              {ownOrders.map(orderRow)}
              {planSales.length > 0 && (
                <Row title={`${planSales.length} purchase${planSales.length === 1 ? "" : "s"} from your plans will be sold at your profit target`} sub="Waiting for the price">
                  {planSales.map(orderRow)}
                </Row>
              )}
              {guarded.length > 0 && (
                <Row
                  title={`${guarded.length} price floor${guarded.length === 1 ? "" : "s"} protect${guarded.length === 1 ? "s" : ""} your purchases`}
                  sub={Number(guarded[0].expiry) > nowS ? `Next date: ${when(guarded[0].expiry)} (${rel(guarded[0].expiry)})` : "A result is on its way"}
                >
                  {guarded.map(guaranteeRow)}
                </Row>
              )}
              {locked > 0n && <Row title={`$${f7(locked)} locked for price floors you sell`} sub="Not counted in your total. Every offer is listed under History." />}
            </div>
          )}
        </Card>
      </div>
      {stopped && <p className="text-base text-fg">{STOPPED} <TxLink hash={stopped} /></p>}
      <TxStatus s={tx} />
      {w.actAs !== "wallet" && (
        <Advanced title="Withdraw to a Stellar wallet">
          <EvmWithdraw account={who} balances={d ? { ...d.bal, TESTUSD: d.usd } : null} onDone={() => data.refresh()} />
        </Advanced>
      )}

      <Advanced title={`History${ended.length + past.length > 0 ? `: ${ended.length} finished plan${ended.length === 1 ? "" : "s"}, ${past.length} finished price floor${past.length === 1 ? "" : "s"}` : ""}`}>
      {ended.length > 0 && <Card title="Finished plans"><div className="-my-4 divide-y divide-line">{ended.map((p) => <PlanCard key={`${p.contract}${p.id}`} plan={p} compact onChange={() => data.refresh()} />)}</div></Card>}
      {past.length > 0 && <Card title="Finished price floors"><div className="-my-4 divide-y divide-line">{past.map(guaranteeRow)}</div></Card>}
      {gainsPast.length > 0 && <Card title="Finished shared gains"><div className="-my-4 divide-y divide-line">{gainsPast.map(gainRow)}</div></Card>}
      <Advanced title="Technical tables: every position and offer">
      <Card title="Option positions">
        {!d ? <p className="text-sm text-mute">Loading…</p> : d.mine.length === 0 ? <Empty>No positions as buyer or writer.</Empty> : (
          <table>
            <thead><tr><th>#</th><th>Role</th><th>Asset</th><th>Payoff</th><th className="num">Qty</th><th className="num">Premium</th><th className="num">Collateral</th><th>Expiry</th><th>Status</th><th className="num">Settle px</th><th className="num">Your payout</th><th></th></tr></thead>
            <tbody>
              {d.mine.map((p: Position) => {
                const buyer = p.owner === who;
                const sa = d.settleAfter[String(p.id)];
                return (
                  <tr key={String(p.id)}>
                    <td className="font-mono">{String(p.id)}</td>
                    <td>{buyer ? <Badge tone="testnet">buyer</Badge> : <Badge tone="fixture">writer</Badge>}</td>
                    <td>{p.instrument}</td>
                    <td>{payoffLabel(p.payoff)}</td>
                    <td className="num">{f7(p.qty, 4)}</td>
                    <td className="num">{f7(p.premium_paid)}</td>
                    <td className="num">{f7(p.collateral)}</td>
                    <td className="text-xs">{ts(p.expiry)}<br /><span className="text-mute">{rel(p.expiry)}</span></td>
                    <td><Badge tone={p.status[0] === "Settled" ? "ok" : p.status[0] === "Voided" ? "warn" : "testnet"}>{p.status[0]}</Badge></td>
                    <td className="num">{p.status[0] === "Settled" ? fpx(p.settle_price) : "—"}</td>
                    <td className="num">{p.status[0] === "Open" ? "—" : f7(buyer ? p.buyer_payout : p.writer_payout)}</td>
                    <td className="text-right">
                      {p.status[0] === "Open" && sa && nowS >= Number(sa) && <Button kind="ghost" onClick={() => settle(p.id)} disabled={tx.busy}>Settle</Button>}
                      {p.status[0] === "Open" && sa && nowS < Number(sa) && <span className="text-xs text-mute">settleable {rel(sa)}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="mt-3 text-xs text-mute">
          Settlement is permissionless and uses the instrument&apos;s oracle policy snapshot taken when the offer was written. It can run once the
          observation delay after expiry has passed. If no valid price exists after the void window, the position voids and the buyer&apos;s premium
          is refunded from collateral. Payouts are credited, then claimed.
        </p>
      </Card>

      <Card title="Offers you wrote" className="mt-4">
        {!d ? null : d.offers.length === 0 ? <Empty>None.</Empty> : (
          <table>
            <thead><tr><th>#</th><th>Asset</th><th>Payoff</th><th className="num">Filled / total</th><th className="num">Unassigned collateral</th><th>Valid until</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {d.offers.map((o) => (
                <tr key={String(o.id)}>
                  <td className="font-mono">{String(o.id)}</td>
                  <td>{o.instrument}</td>
                  <td>{payoffLabel(o.payoff)}</td>
                  <td className="num">{f7(o.qty_filled, 4)} / {f7(o.qty_total, 4)}</td>
                  <td className="num">{f7(o.collateral_total - o.collateral_assigned)}</td>
                  <td className="text-xs">{rel(o.valid_until)}</td>
                  <td><Badge tone={o.status[0] === "Open" ? "testnet" : "mute"}>{o.status[0]}</Badge></td>
                  <td className="text-right">{o.status[0] === "Open" && <Button kind="danger" onClick={() => cancelOffer(o.id)} disabled={tx.busy}>Cancel remainder</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      </Advanced>
      </Advanced>
    </>
  );
}
