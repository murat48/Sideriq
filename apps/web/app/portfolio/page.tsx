"use client";
import { Badge, Button, Card, Empty, PageHeader, Stat, TxStatus, useAsync, useTx } from "@/components/ui";
import { D } from "@/lib/config";
import { f7, fpx, payoffLabel, rel, ts } from "@/lib/format";
import { allOffers, allPositions, credit, type Position } from "@/lib/protocol";
import { addr, balance, tryRead, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { EvmWithdraw } from "@/components/EvmWithdraw";
import { PRODUCTS } from "@/lib/products";

export default function Portfolio() {
  const w = useWallet();
  const act = useAct();
  const tx = useTx();
  const who = w.actor;
  const data = useAsync(async () => {
    if (!who) return null;
    const [usd, held, cr, positions, offers] = await Promise.all([
      balance(D.testusd, who),
      Promise.all(PRODUCTS.map(async (p) => [p.id, await balance(p.token, who)] as const)),
      credit(who),
      allPositions(),
      allOffers(),
    ]);
    const bal: Record<string, bigint> = Object.fromEntries(held);
    const mine = positions.filter((p) => p.owner === who || p.writer === who).reverse();
    const settleAfter = await Promise.all(
      mine.filter((p) => p.status[0] === "Open").map(async (p) => [String(p.id), await tryRead<bigint>(D.options_market, "settle_after", [u64(p.id)])] as const),
    );
    return { usd, bal, cr, mine, offers: offers.filter((o) => o.writer === who).reverse(), settleAfter: Object.fromEntries(settleAfter) };
  }, [who], 30_000);

  const settle = (id: bigint) => tx.run((st) => act(D.options_market, "settle", [u64(id)], st, false)).then(() => data.refresh());
  const claim = () => tx.run((st) => act(D.options_market, "claim", [addr(who!)], st, false)).then(() => data.refresh());
  const cancelOffer = (id: bigint) => tx.run((st) => act(D.options_market, "cancel_offer", [addr(who!), u64(id)], st)).then(() => data.refresh());

  if (!who) return (<><PageHeader title="Portfolio" /><Empty>Connect a wallet to view balances and positions.</Empty></>);
  const d = data.data;
  const nowS = Math.floor(Date.now() / 1000);

  return (
    <>
      <PageHeader title="Portfolio" sub={<>Account <span className="break-all font-mono text-sm text-accent">{who}</span>{w.actAs === "smart" && <> · <Badge tone="ok">ML-DSA smart account</Badge></>}{w.actAs === "evm" && <> · <Badge tone="ok">controlled by MetaMask</Badge></>}</>} />
      <div className="grid grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-3 lg:grid-cols-5">
        <Stat label="TESTUSD" value={d ? f7(d.usd) : "…"} sub="test settlement token" />
        {PRODUCTS.map((p) => (
          <Stat key={p.id} label={p.id} value={d ? f7(d.bal[p.id] ?? 0n, p.qtyDp) : "…"} sub={`${p.name} (test RWA token${p.fixture ? ", FIXTURE price" : ""})`} />
        ))}
        <Stat
          label="Claimable from options market"
          value={d ? f7(d.cr) : "…"}
          sub={d && d.cr > 0n ? <Button onClick={claim} disabled={tx.busy}>Claim</Button> : "settled payouts and refunds"}
        />
      </div>
      <TxStatus s={tx} />
      {w.actAs === "evm" && <EvmWithdraw account={who} balances={d ? { ...d.bal, TESTUSD: d.usd } : null} onDone={() => data.refresh()} />}

      <Card title="Option positions" className="mt-6">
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
    </>
  );
}
