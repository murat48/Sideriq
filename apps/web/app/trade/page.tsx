"use client";
import { useEffect, useState } from "react";
import { Addr, Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { AmountHelp } from "@/components/AmountHelp";
import { useDollarRoom } from "@/components/AmountHelp";
import { D, VENUES } from "@/lib/config";
import { f7, fpx, rel, safeP7, variant } from "@/lib/format";
import { allOrders, ammQuote, spotPrice } from "@/lib/protocol";
import { addr, balance, enumVal, i128, none, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { stopMinOut } from "@/lib/autosell";
import { ProductPicker, productByToken, useProduct } from "@/lib/products";

const S7 = 10_000_000n;

export default function Trade() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const { product: P } = useProduct(true);
  // The TEST AMM is a single TESTUSD/TGOLD pool; Soroswap and Aquarius serve every product.
  const venues = VENUES.filter((v) => P.id === "TGOLD" || v.key !== "test_amm");
  const [side, setSide] = useState<"Buy" | "Sell" | "StopLoss">("Buy");
  const [type, setType] = useState<"market" | "limit">("market");
  const [amount, setAmount] = useState("500");
  const [limit, setLimit] = useState("4000");
  const [slip, setSlip] = useState("1.0");
  const [days, setDays] = useState("30");
  const [venueSel, setVenue] = useState<string>(VENUES[0]?.adapter ?? D.test_amm);
  const venue = venues.some((v) => v.adapter === venueSel) ? venueSel : (venues[0]?.adapter ?? venueSel);
  const venueName = venues.find((v) => v.adapter === venue)?.name ?? "venue";

  const amt = safeP7(amount);
  const lim = safeP7(limit);
  const tokenIn = side === "Buy" ? D.testusd : P.token;
  const tokenOut = side === "Buy" ? P.token : D.testusd;

  const q = useAsync(async () => {
    const ref = await spotPrice(P.id).catch(() => null);
    const out = amt && amt > 0n ? await ammQuote(tokenIn, tokenOut, amt, venue).catch(() => null) : null;
    return { ref, out };
  }, [amount, side, venue, P.id], 20_000);

  const bal = useAsync(async () => (w.actor ? { usd: await balance(D.testusd, w.actor), gold: await balance(P.token, w.actor) } : null), [w.actor, P.id]);
  const dollars = useDollarRoom(bal.data?.usd ?? null);
  // When the product changes, start the limit near its reference price (5% above for a buy, 5% below otherwise).
  const refPx = q.data?.ref?.price ?? null;
  const [limitFor, setLimitFor] = useState("");
  useEffect(() => {
    if (!refPx || limitFor === P.id + side) return;
    setLimitFor(P.id + side);
    setLimit(fpx((refPx * (side === "Buy" ? 105n : 95n)) / 100n).replace(/,/g, ""));
  }, [refPx, P.id, side, limitFor]);
  const orders = useAsync(allOrders, [], 20_000);

  const out = q.data?.out ?? null;
  const execPrice = amt && out && out > 0n ? (side === "Buy" ? (amt * S7) / out : (out * S7) / amt) : null;
  const slipBps = BigInt(Math.round(Number(slip) * 100) || 0);
  const minOut = out ? (out * (10_000n - slipBps)) / 10_000n : 0n;

  async function submit() {
    if (!w.actor || !amt || !lim) return;
    const waits = type === "limit" || side === "StopLoss";
    // "now" orders stay short: the order bot leaves orders of 15 minutes or less to their owner
    const deadline = BigInt(Math.floor(Date.now() / 1000) + (waits ? Math.min(30, Math.max(1, Number(days) || 30)) * 86400 : 600));
    const kind = enumVal(side, i128(amt), i128(lim), i128(side === "StopLoss" ? stopMinOut(amt, lim) : type === "market" ? minOut : 1n));
    const r = await tx.run(async (st) => {
      const created = await act(D.order_engine, "create_order", [addr(w.actor!), addr(w.actor!), sym(P.id), kind, u64(deadline)], (m) => st("Escrow: " + m));
      if (waits) return created;
      return act(D.order_engine, "execute", [u64(BigInt(created.value as bigint)), addr(venue), none()], (m) => st("Execute: " + m), false);
    });
    if (r) {
      orders.refresh();
      bal.refresh();
    }
  }

  const exec = (id: bigint) => tx.run((st) => act(D.order_engine, "execute", [u64(id), addr(venue), none()], st, false)).then(() => orders.refresh());
  const cancel = (id: bigint) => tx.run((st) => act(D.order_engine, "cancel", [addr(w.actor!), u64(id)], st)).then(() => (orders.refresh(), bal.refresh()));

  const mine = (orders.data ?? []).filter((o) => o.owner === w.actor).reverse();
  const sym_ = (token: string) => (token === D.testusd ? "TESTUSD" : (productByToken(token)?.id ?? "?"));

  return (
    <>
      <PageHeader
        title="Spot trading"
        sub={`Buy or sell ${P.id} without protection, now or at a price you set. Stop-loss orders trigger on the ${P.source} reference price${P.fixture ? " (a FIXTURE, not market data)" : ""}. Funds stay in the order engine until the order executes or you cancel it.`}
      />
      <ProductPicker className="mb-4" />
      <div className="grid gap-4 lg:grid-cols-5 lg:items-start">
        <Card title="New order" className="lg:col-span-2" right={<Badge tone="fixture">{venueName} · test liquidity</Badge>}>
          <div className="mb-4 grid grid-cols-3 gap-1 rounded-lg bg-well p-1">
            {(["Buy", "Sell", "StopLoss"] as const).map((s) => (
              <button key={s} onClick={() => setSide(s)} className={`rounded-md px-2 py-1.5 text-sm font-medium ${side === s ? "bg-field text-fg" : "text-mute hover:text-fg"}`}>
                {s === "StopLoss" ? "Stop-loss" : s}
              </button>
            ))}
          </div>
          <div className="space-y-3">
            <Field label="Spot venue" hint={venues.find((v) => v.adapter === venue)?.note}>
              <Select value={venue} onChange={(e) => setVenue(e.target.value)}>
                {venues.map((v) => (
                  <option key={v.key} value={v.adapter}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </Field>
            {side !== "StopLoss" && (
              <Field label="Order type">
                <Select value={type} onChange={(e) => setType(e.target.value as "market" | "limit")}>
                  <option value="market">Market: now, two signatures</option>
                  <option value="limit">Limit: waits in escrow, the order bot executes it</option>
                </Select>
              </Field>
            )}
            <Field label={side === "Buy" ? "Spend (TESTUSD)" : `Sell (${P.id})`} hint={bal.data ? `Balance: ${f7(bal.data.usd)} TESTUSD · ${f7(bal.data.gold, P.qtyDp)} ${P.id}` : undefined}>
              <Input value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <AmountHelp room={side === "Buy" ? dollars.room : (bal.data?.gold ?? null)} dp={side === "Buy" ? 2 : 7} value={amount} onPick={setAmount} />
            <Field
              label={side === "Buy" ? `Max price per ${P.id}` : side === "Sell" ? `Min price per ${P.id}` : "Trigger: sell when reference ≤"}
              hint={side === "StopLoss" ? "A trigger, not a guaranteed exit price. It never sells more than 5% below the trigger." : `Effective execution price, TESTUSD per 1 ${P.id}`}
            >
              <Input value={limit} onChange={(e) => setLimit(e.target.value)} />
            </Field>
            {type === "market" && side !== "StopLoss" && (
              <Field label="Max slippage vs quote (%)">
                <Input value={slip} onChange={(e) => setSlip(e.target.value)} />
              </Field>
            )}
            {(type === "limit" || side === "StopLoss") && (
              <Field label="Valid for (days, up to 30)">
                <Input value={days} onChange={(e) => setDays(e.target.value)} />
              </Field>
            )}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Stat label="Quote out" value={out !== null ? f7(out, side === "Buy" ? P.qtyDp : 2) : "—"} sub={side === "Buy" ? P.id : "TESTUSD"} />
            <Stat label="Effective price" value={execPrice ? fpx(execPrice) : "—"} sub={q.data?.ref ? `oracle ref ${fpx(q.data.ref.price)}` : "oracle ref unavailable (stale?)"} />
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Button onClick={w.canAct ? submit : w.connect} disabled={w.canAct ? !w.actor || !amt || !lim || tx.busy : w.connecting}>
              {!w.canAct ? "Connect wallet" : side === "StopLoss" ? "Place stop-loss" : type === "market" ? `${side} now` : "Place limit order"}
            </Button>
            {w.actAs === "smart" && <Badge tone="ok">ML-DSA signed</Badge>}
          </div>
          <TxStatus s={tx} />
        </Card>

        <Card title="Your orders" className="lg:col-span-3" right={<Button kind="ghost" onClick={orders.refresh}>Refresh</Button>}>
          {!w.actor ? (
            <Empty>Connect a wallet to see your orders.</Empty>
          ) : mine.length === 0 ? (
            <Empty>No orders for {w.actor.slice(0, 6)}… yet.</Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Kind</th>
                  <th className="num">Escrow</th>
                  <th>Status</th>
                  <th>Result</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {mine.map((o) => (
                  <tr key={String(o.id)}>
                    <td className="font-mono">{String(o.id)}</td>
                    <td>
                      {variant(o.kind)}
                      {o.remote_ref && <Badge tone="testnet">remote</Badge>}
                    </td>
                    <td className="num">
                      {f7(o.escrow_amount, 4)} {sym_(o.escrow_token)}
                    </td>
                    <td>
                      <Badge tone={o.status[0] === "Executed" ? "ok" : o.status[0] === "Open" ? "testnet" : "mute"}>{o.status[0]}</Badge>
                      {o.status[0] === "Open" && <span className="ml-2 text-xs text-mute">deadline {rel(o.deadline)}</span>}
                    </td>
                    <td className="text-xs">
                      {o.result ? `spent ${f7(o.result.spent, 4)} → got ${f7(o.result.received, 4)}${o.result.option_position ? ` · option #${o.result.option_position}` : ""}` : "—"}
                    </td>
                    <td className="space-x-1 text-right">
                      {o.status[0] === "Open" && (
                        <>
                          <Button kind="ghost" onClick={() => exec(o.id)} disabled={tx.busy}>
                            Execute
                          </Button>
                          <Button kind="danger" onClick={() => cancel(o.id)} disabled={tx.busy}>
                            Cancel
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-4 text-xs text-mute">
            Execution goes through allow-listed swap adapters only: Soroswap and Aquarius (their public testnet routers, with TESTUSD/TGOLD, TESTUSD/TSILVER, TESTUSD/TEUR and TESTUSD/TBOND pools
            seeded by the deployer) and the SIDERIQ TEST AMM (<Addr a={D.test_amm} />, TGOLD only). The engine checks balance deltas, so an adapter that lies about its output reverts the whole order.
          </p>
        </Card>
      </div>
    </>
  );
}
