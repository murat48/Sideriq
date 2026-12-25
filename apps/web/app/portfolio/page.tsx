"use client";
import Link from "next/link";
import { Advanced, Badge, Button, Card, Empty, PageHeader, TxStatus, useAsync, useTx } from "@/components/ui";
import { D } from "@/lib/config";
import { f7, fpx, payoffLabel, rel, ts } from "@/lib/format";
import { PlanCard } from "@/components/PlanCard";
import { allOffers, allOrders, allPositions, credit, plansOf, spotPrice, switchesOf, type Position } from "@/lib/protocol";
import { addr, balance, tryRead, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { EvmWithdraw } from "@/components/EvmWithdraw";
import { Ingot, PRODUCTS } from "@/lib/products";

export default function Portfolio() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const who = w.actor;
  const data = useAsync(async () => {
    if (!who) return null;
    const [usd, held, cr, positions, offers, prices, orders, plans, switches] = await Promise.all([
      balance(D.testusd, who),
      Promise.all(PRODUCTS.map(async (p) => [p.id, await balance(p.token, who)] as const)),
      credit(who),
      allPositions(),
      allOffers(),
      Promise.all(PRODUCTS.map(async (p) => [p.id, await spotPrice(p.id).then((x) => x.price).catch(() => null)] as const)),
      allOrders(),
      plansOf(who),
      D.auto_switch ? switchesOf(who) : [],
    ]);
    const bal: Record<string, bigint> = Object.fromEntries(held);
    const mine = positions.filter((p) => p.owner === who || p.writer === who).reverse();
    const settleAfter = await Promise.all(
      mine.filter((p) => p.status[0] === "Open").map(async (p) => [String(p.id), await tryRead<bigint>(D.options_market, "settle_after", [u64(p.id)])] as const),
    );
    return { usd, bal, plans, switches: switches.filter((o) => o.status[0] === "Open"), waiting: orders.filter((o) => o.owner === who && o.status[0] === "Open"), px: Object.fromEntries(prices) as Record<string, bigint | null>, cr, mine, offers: offers.filter((o) => o.writer === who).reverse(), settleAfter: Object.fromEntries(settleAfter) };
  }, [who], 30_000);

  // one button: settle first if nobody has, then pay out everything this account is owed
  const collect = (id?: bigint) =>
    tx.run(async (st) => {
      const s = id !== undefined ? await act(D.options_market, "settle", [u64(id)], (m) => st("Checking the price: " + m), false) : null;
      const due = await credit(who!);
      if (due <= 0n && s) return s;
      return act(D.options_market, "claim", [addr(who!)], (m) => st("Paying you: " + m), false);
    }).then(() => data.refresh());
  const settle = (id: bigint) => tx.run((st) => act(D.options_market, "settle", [u64(id)], st, false)).then(() => data.refresh());
  const cancelOrder = (id: bigint) => tx.run((st) => act(D.order_engine, "cancel", [addr(who!), u64(id)], st)).then(() => data.refresh());
  const cancelSwitch = (contract: string, id: bigint) => tx.run((st) => act(contract, "cancel", [u64(id)], st)).then(() => data.refresh());
  const cancelOffer = (id: bigint) => tx.run((st) => act(D.options_market, "cancel_offer", [addr(who!), u64(id)], st)).then(() => data.refresh());

  if (!who)
    return (
      <>
        <PageHeader title="My gold" sub="What you own, what is guaranteed, and what is waiting to be paid to you." />
        <Empty>
          <p className="mb-4">Connect a wallet to see your gold.</p>
          <Button onClick={w.connect} disabled={w.connecting}>{w.connecting ? "Connecting…" : "Connect wallet"}</Button>
        </Empty>
      </>
    );
  const d = data.data;
  const nowS = Math.floor(Date.now() / 1000);
  // running plans first, then every plan that bought something, newest first
  const plans = (d?.plans ?? []).filter((p) => p.status[0] === "Active" || p.buys.length > 0).sort((a, b) => Number(b.status[0] === "Active") - Number(a.status[0] === "Active"));
  const card = (p: (typeof plans)[number]) => <PlanCard key={`${p.contract}${p.id}`} plan={p} onChange={() => data.refresh()} />;
  const bought = d?.mine.filter((p) => p.owner === who) ?? [];
  const held = PRODUCTS.filter((p) => (d?.bal[p.id] ?? 0n) > 0n);

  return (
    <>
      <PageHeader title="My gold" sub={<>Account <span className="break-all font-mono text-sm text-accent">{who}</span>{w.actAs === "smart" && <> · <Badge tone="ok">protected with ML-DSA</Badge></>}{w.actAs === "evm" && <> · <Badge tone="ok">controlled by your Ethereum wallet</Badge></>}</>} />
      {d && d.cr > 0n && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-4 rounded-xl bg-slab p-5 text-paper sm:p-6">
          <div>
            <div className="display text-3xl tabular-nums text-guard">${f7(d.cr)}</div>
            <div className="mt-1 text-sm">is waiting for you from the options market</div>
          </div>
          <Button onClick={() => collect()} disabled={tx.busy}>Get paid</Button>
        </div>
      )}
      {plans.length > 0 && (
        <div className="mb-4 grid gap-4 lg:grid-cols-2 lg:items-start">{plans.slice(0, 4).map(card)}</div>
      )}
      {plans.length > 4 && (
        <details className="mb-4">
          <summary className="cursor-pointer text-sm font-medium text-accent">{plans.length - 4} earlier plan{plans.length === 5 ? "" : "s"}</summary>
          <div className="mt-3 grid gap-4 lg:grid-cols-2 lg:items-start">{plans.slice(4).map(card)}</div>
        </details>
      )}
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card title="You own">
          {!d ? <p className="text-sm text-mute">{data.error ?? "Loading…"}</p> : (
            <ul className="divide-y divide-line">
              {held.map((p) => {
                const px = d.px[p.id];
                const v = d.bal[p.id];
                return (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-3">
                    <span className="flex items-center font-medium text-fg"><Ingot color={p.tint} />{p.name}</span>
                    <span className="text-right">
                      <span className="block font-medium tabular-nums text-fg">{f7(v, p.qtyDp)} {p.id}</span>
                      <span className="block text-sm tabular-nums text-mute">{px ? `worth $${f7((v * px) / 10_000_000n)}` : "no live price"}</span>
                    </span>
                  </li>
                );
              })}
              {d.switches.map((o) => {
                const p = PRODUCTS.find((x) => x.id === o.terms.from);
                return (
                  <li key={`${o.contract}${o.id}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <span className="min-w-0">
                      <span className="flex items-center font-medium tabular-nums text-fg">
                        {p && <Ingot color={p.tint} />}
                        {f7(o.terms.amount, p?.qtyDp ?? 4)} {o.terms.from}
                      </span>
                      <span className="block text-sm tabular-nums text-mute">
                        Waiting to become {o.terms.to} if it {o.terms.above ? "rises" : "falls"} to ${fpx(o.terms.trigger)} · ends {rel(o.terms.deadline)}
                      </span>
                    </span>
                    <Button kind="ghost" onClick={() => cancelSwitch(o.contract, o.id)} disabled={tx.busy}>Cancel</Button>
                  </li>
                );
              })}
              {d.waiting.map((o) => {
                const p = PRODUCTS.find((x) => x.id === o.instrument);
                const sells = o.kind[0] === "StopLoss" || o.kind[0] === "Sell";
                return (
                  <li key={`o${o.id}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <span className="min-w-0">
                      <span className="flex items-center font-medium tabular-nums text-fg">
                        {p && <Ingot color={p.tint} />}
                        {f7(o.escrow_amount, sells ? (p?.qtyDp ?? 4) : 2)} {sells ? o.instrument : "TESTUSD"}
                      </span>
                      <span className="block text-sm tabular-nums text-mute">
                        {sells ? `Waiting to be sold if it ${o.kind[0] === "Sell" ? "rises" : "falls"} to $${fpx(o.kind[2] as bigint)}` : `Waiting in a ${o.instrument} order`} · ends {rel(o.deadline)}
                      </span>
                    </span>
                    <Button kind="ghost" onClick={() => cancelOrder(o.id)} disabled={tx.busy}>Cancel</Button>
                  </li>
                );
              })}
              <li className="flex items-center justify-between gap-3 py-3">
                <span className="font-medium text-fg">Test dollars</span>
                <span className="font-medium tabular-nums text-fg">{f7(d.usd)} TESTUSD</span>
              </li>
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold">
            <Link href="/protected" className="text-accent hover:underline">Buy</Link>
            <Link href="/sell" className="text-accent hover:underline">Sell</Link>
          </div>
        </Card>
        <Card title="Guaranteed prices">
          {!d ? <p className="text-sm text-mute">Loading…</p> : bought.length === 0 ? <Empty>None yet. Every purchase on the Buy page comes with one.</Empty> : (
            <ul className="divide-y divide-line">
              {bought.map((p) => {
                const pr = PRODUCTS.find((x) => x.id === p.instrument);
                const st = p.status[0];
                const sa = d.settleAfter[String(p.id)];
                const ready = st === "Open" && !!sa && nowS >= Number(sa);
                return (
                  <li key={String(p.id)} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="font-medium tabular-nums text-fg">
                        {f7(p.qty, pr?.qtyDp ?? 4)} {p.instrument} at ${fpx(p.payoff[1])}{p.payoff[0] === "PutSpread" ? ` (covered down to $${fpx(p.payoff[2])})` : ""}
                      </div>
                      <div className="mt-0.5 text-sm text-mute">
                        {st === "Settled" ? `The price was $${fpx(p.settle_price)}. ${p.buyer_payout > 0n ? `Payment: $${f7(p.buyer_payout)}.` : "No payment was needed."}`
                          : st === "Voided" ? `No valid price that day. $${f7(p.buyer_payout)} refunded.`
                            : ready ? "The date has passed. This is settled and paid to you automatically; you can also do it now."
                              : st === "Open" && nowS >= Number(p.expiry) ? "The date has passed. The result comes about 10 minutes later."
                              : `Counts on ${ts(p.expiry)} (${rel(p.expiry)})`}
                      </div>
                    </div>
                    {ready ? <Button onClick={() => collect(p.id)} disabled={tx.busy}>Get result</Button>
                      : <Badge tone={st === "Settled" ? "ok" : st === "Voided" ? "warn" : "testnet"}>{st === "Open" ? "Active" : st === "Settled" ? "Finished" : "Refunded"}</Badge>}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
      <TxStatus s={tx} />
      {w.actAs !== "wallet" && <EvmWithdraw account={who} balances={d ? { ...d.bal, TESTUSD: d.usd } : null} onDone={() => data.refresh()} />}

      <Advanced title="All positions and offers, in detail">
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
    </>
  );
}
