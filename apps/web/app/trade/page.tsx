"use client";
import { useState } from "react";
import { Addr, Badge, Button, Card, Empty, Field, Input, PageHeader, Select, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { D, VENUES } from "@/lib/config";
import { f7, rel, safeP7, variant } from "@/lib/format";
import { allOrders, ammQuote, spotPrice } from "@/lib/protocol";
import { addr, balance, enumVal, i128, none, sym, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";

const S7 = 10_000_000n;

export default function Trade() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const [side, setSide] = useState<"Buy" | "Sell" | "StopLoss">("Buy");
  const [type, setType] = useState<"market" | "limit">("market");
  const [amount, setAmount] = useState("500");
  const [limit, setLimit] = useState("4000");
  const [slip, setSlip] = useState("1.0");
  const [ttl, setTtl] = useState("60");
  const [venue, setVenue] = useState<string>(VENUES[0]?.adapter ?? D.test_amm);
  const venueName = VENUES.find((v) => v.adapter === venue)?.name ?? "venue";

  const amt = safeP7(amount);
  const lim = safeP7(limit);
  const tokenIn = side === "Buy" ? D.testusd : D.tgold;
  const tokenOut = side === "Buy" ? D.tgold : D.testusd;

  const q = useAsync(async () => {
    const ref = await spotPrice("TGOLD").catch(() => null);
    const out = amt && amt > 0n ? await ammQuote(tokenIn, tokenOut, amt, venue).catch(() => null) : null;
    return { ref, out };
  }, [amount, side, venue], 20_000);

  const bal = useAsync(async () => (w.actor ? { usd: await balance(D.testusd, w.actor), gold: await balance(D.tgold, w.actor) } : null), [w.actor]);
  const orders = useAsync(allOrders, [], 20_000);

  const out = q.data?.out ?? null;
  const execPrice = amt && out && out > 0n ? (side === "Buy" ? (amt * S7) / out : (out * S7) / amt) : null;
  const slipBps = BigInt(Math.round(Number(slip) * 100) || 0);
  const minOut = out ? (out * (10_000n - slipBps)) / 10_000n : 0n;

  async function submit() {
    if (!w.actor || !amt || !lim) return;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + Number(ttl) * 60);
    const kind = enumVal(side, i128(amt), i128(lim), i128(type === "market" ? minOut : 1n));
    const r = await tx.run(async (st) => {
      const created = await act(D.order_engine, "create_order", [addr(w.actor!), addr(w.actor!), sym("TGOLD"), kind, u64(deadline)], (m) => st("Escrow: " + m));
      if (type === "limit" || side === "StopLoss") return created;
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

  return (
    <>
      <PageHeader
        title="Trade"
        sub="Spot, limit and stop orders for TGOLD on Stellar. Funds are escrowed in the order engine; execution is permissionless (any keeper may execute) and succeeds only if your limit and min-out hold at execution time. Stop-loss triggers use the guarded oracle reference."
      />
      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="New order" className="lg:col-span-2" right={<Badge tone="fixture">{venueName} · test liquidity</Badge>}>
          <div className="mb-4 grid grid-cols-3 gap-1 rounded-md border border-line p-1">
            {(["Buy", "Sell", "StopLoss"] as const).map((s) => (
              <button key={s} onClick={() => setSide(s)} className={`rounded px-2 py-1.5 text-sm ${side === s ? "bg-ice/15 text-ice" : "text-mute"}`}>
                {s === "StopLoss" ? "Stop-loss" : s}
              </button>
            ))}
          </div>
          <div className="space-y-3">
            <Field label="Spot venue" hint={VENUES.find((v) => v.adapter === venue)?.note}>
              <Select value={venue} onChange={(e) => setVenue(e.target.value)}>
                {VENUES.map((v) => (
                  <option key={v.key} value={v.adapter}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </Field>
            {side !== "StopLoss" && (
              <Field label="Order type">
                <Select value={type} onChange={(e) => setType(e.target.value as "market" | "limit")}>
                  <option value="market">Market (escrow + execute now, two transactions)</option>
                  <option value="limit">Limit (escrow; any keeper executes when the limit is met)</option>
                </Select>
              </Field>
            )}
            <Field label={side === "Buy" ? "Spend (TESTUSD)" : "Sell (TGOLD)"} hint={bal.data ? `Balance: ${f7(bal.data.usd)} TESTUSD · ${f7(bal.data.gold, 4)} TGOLD` : undefined}>
              <Input value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field
              label={side === "Buy" ? "Max price per TGOLD" : side === "Sell" ? "Min price per TGOLD" : "Trigger: sell when reference ≤"}
              hint={side === "StopLoss" ? "A trigger, not a guaranteed exit price. Your min-out still applies." : "Effective execution price, TESTUSD per 1 TGOLD"}
            >
              <Input value={limit} onChange={(e) => setLimit(e.target.value)} />
            </Field>
            {type === "market" && side !== "StopLoss" && (
              <Field label="Max slippage vs quote (%)">
                <Input value={slip} onChange={(e) => setSlip(e.target.value)} />
              </Field>
            )}
            <Field label="Order lifetime (minutes)">
              <Input value={ttl} onChange={(e) => setTtl(e.target.value)} />
            </Field>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Stat label="Quote out" value={out !== null ? f7(out, side === "Buy" ? 4 : 2) : "—"} sub={side === "Buy" ? "TGOLD" : "TESTUSD"} />
            <Stat label="Effective price" value={execPrice ? f7(execPrice) : "—"} sub={q.data?.ref ? `oracle ref ${f7(q.data.ref.price)}` : "oracle ref unavailable (stale?)"} />
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Button onClick={submit} disabled={!w.actor || !amt || !lim || tx.busy}>
              {!w.address ? "Connect wallet" : side === "StopLoss" ? "Place stop-loss" : type === "market" ? `${side} now` : "Place limit order"}
            </Button>
            {w.actAs === "smart" && <Badge tone="ok">ML-DSA signed</Badge>}
          </div>
          <TxStatus s={tx} />
        </Card>

        <Card title="Your orders" className="lg:col-span-3" right={<Button kind="ghost" onClick={orders.refresh}>Refresh</Button>}>
          {!w.actor ? (
            <Empty>Connect Freighter to see your orders.</Empty>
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
                      {f7(o.escrow_amount, 4)} {o.escrow_token === D.testusd ? "TESTUSD" : "TGOLD"}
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
            Execution goes through allow-listed swap adapters only: Soroswap and Aquarius (their public testnet routers, with TESTUSD/TGOLD pools seeded by
            the deployer) and the SIDERIQ TEST AMM (<Addr a={D.test_amm} />). The engine checks balance deltas, so an adapter that lies about its output reverts the whole order.
          </p>
        </Card>
      </div>
    </>
  );
}
