"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { Advanced, Badge, Button, Card, Empty, Field, Input, PageHeader, TxStatus, useAsync, useTx } from "@/components/ui";
import { FEE_BPS } from "@sideriq/sdk";
import { limitMinOut, stopMinOut } from "@/lib/autosell";
import { D, VENUES } from "@/lib/config";
import { f7, fpx, rel, safeP7, S7 } from "@/lib/format";
import { allOrders, ammQuote, spotPrice, switchesOf } from "@/lib/protocol";
import { addr, balance, enumVal, i128, struct, sym, u32, u64 } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { useEvmWallet } from "@/lib/evm";
import { DEFAULT_WITHDRAW_LIMITS, evmSpendLimit, policyAllows, policyWithRecipient } from "@/lib/evmAccount";
import { accountStatus, addTrustlines, missingTrust } from "@/lib/onboard";
import { AmountHelp, least } from "@/components/AmountHelp";
import { MarketClosed } from "@/components/MarketClosed";
import { ProductPicker, REAL_PRODUCTS, productById, useProduct } from "@/lib/products";
import { Chip, Line } from "@/components/Choices";

type Dir = "falls" | "rises";
const CHIPS: Record<Dir, bigint[]> = { falls: [3n, 5n, 10n], rises: [5n, 10n, 20n] };
const plain = (v: bigint) => fpx(v).replace(/,/g, "");
const exact = (v: bigint) => f7(v, 7).replace(/,/g, "").replace(/\.?0+$/, "");
const day = (secs: number) => new Date(secs * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** A switch order may trade at most this far below the market price, on the sale and on the purchase. */
const SWITCH_SLIP_BPS = 150;

/**
 * Automatic sale: the tokens wait in the order engine's escrow and are sold when
 * the price is reached. "Falls to" is the engine's StopLoss (triggered by the
 * oracle reference price), "rises to" is a limit Sell (triggered by what a pool
 * really pays). An empty price is not used. With both prices the amount is split into
 * two orders, because each order locks its own tokens. scripts/ts/order-bot.ts executes them; `execute` is permissionless.
 * With another product chosen for the money, the order goes to the auto-switch contract instead, which sells and
 * buys in one transaction; there both prices follow the oracle reference price.
 */
export default function Sell() {
  const { product: P } = useProduct();
  return (
    <>
      <PageHeader title={`Sell ${P.noun}`} sub={P.fixture ? P.blurb : "Set your price now. You do not have to watch the market."} />
      <div className="mb-4 flex flex-wrap items-center gap-3"><ProductPicker fixtures /></div>
      <MarketClosed />
      <SellOrders />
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
  const [intoId, setInto] = useState(""); // "" keeps the dollars
  const T = intoId && intoId !== P.id ? productById(intoId) : undefined;

  const venues = VENUES.filter((v) => P.id === "TGOLD" || v.key !== "test_amm");
  const ref = useAsync(() => spotPrice(P.id).then((r) => ({ id: P.id, price: r.price })).catch(() => null), [P.id], 30_000);
  const spot = ref.data?.id === P.id ? ref.data.price : null;
  const bal = useAsync(async () => (w.actor ? { id: P.id, v: await balance(P.token, w.actor) } : null), [w.actor, P.id], 30_000);
  const have = bal.data?.id === P.id ? bal.data.v : null;
  const orders = useAsync(allOrders, [], 30_000);
  const switches = useAsync(async () => (w.actor && D.auto_switch ? switchesOf(w.actor) : []), [w.actor], 30_000);
  const toRef = useAsync(async () => (T ? { id: T.id, price: (await spotPrice(T.id)).price } : null), [T?.id], 30_000);
  const toSpot = T && toRef.data?.id === T.id ? toRef.data.price : null;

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
  // an account made before this product was listed has no limit for it yet; it is added with the order
  const base = DEFAULT_WITHDRAW_LIMITS[P.id];
  const lim = cap.data ? (cap.data.lim ?? (base && { ...base, spentToday: 0n })) : undefined;
  // with two prices each order sells half, so the limit per order counts twice
  const sellable = have === null ? null : lim ? least(have, lim.perTx * BigInt(Math.max(1, used.length)), lim.perDay - lim.spentToday) : have;
  const biggest = legs.reduce((a, l) => (l.qty > a ? l.qty : a), 0n);

  const problem = badPrice
    ? `"${prices[badPrice]}" is not a price.`
    : fall && spot && fall.price >= spot
      ? `${P.name} is at $${fpx(spot)} now, so "falls to $${fpx(fall.price)}" would sell right away. Choose a lower price.`
      : rise && spot && rise.price <= spot
        ? `${P.name} is at $${fpx(spot)} now, so "rises to $${fpx(rise.price)}" would sell right away. Choose a higher price.`
        : !T && rise && pool.data?.qty === rise.qty && rise.qty > 0n && pool.data.out >= rise.minOut
          ? `The pools already pay $${fpx((pool.data.out * S7) / rise.qty)} now, so "rises to" would sell right away. Choose a higher price.`
          : !ok
            ? null
            : have !== null && qty > have
              ? `You have ${f7(have, P.qtyDp)} ${P.id} on this account.`
              : cap.data && !lim
                ? `Your account has no selling limit for ${P.id} yet, so it cannot sell it.`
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
    const who = w.actor;
    const target = T;
    const r = await tx.run(async (st) => {
      let last;
      if (target && w.actAs === "wallet" && w.address) {
        const need = missingTrust(await accountStatus(w.address)).filter((a) => a.getCode() === target.id);
        if (need.length) await addTrustlines(w.address, w.sign, need, (m) => st(`Allow ${target.id} on your account: ` + m));
      }
      if (w.actAs !== "wallet") {
        const add = !cap.data?.lim && base ? { token: P.token, ...base } : undefined;
        const calls = target && !(await policyAllows(who, D.auto_switch, ["create", "cancel"])) ? ["create", "cancel"] : undefined;
        if (add || calls)
          await act(who, "set_policy", [await policyWithRecipient(who, target ? D.auto_switch : D.order_engine, add, calls)], (m) => st("Allow this order on your account: " + m));
      }
      for (const [i, l] of todo.entries()) {
        const step = todo.length > 1 ? `${i + 1}/${todo.length} ` : "";
        const ends = u64(Math.floor(Date.now() / 1000) + days * 86400);
        if (target) {
          last = await act(D.auto_switch, "create", [addr(who), struct({
            from: sym(P.id), to: sym(target.id), amount: i128(l.qty), trigger: i128(l.price), above: nativeToScVal(l.dir === "rises"),
            max_slip_bps: u32(SWITCH_SLIP_BPS), deadline: ends,
          })], (m) => st(step + m));
          sent++;
          continue;
        }
        const kind = enumVal(l.dir === "falls" ? "StopLoss" : "Sell", i128(l.qty), i128(l.price), i128(l.minOut));
        last = await act(D.order_engine, "create_order", [addr(who), addr(who), sym(P.id), kind, ends], (m) => st(step + m));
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
    switches.refresh();
    bal.refresh();
  }
  const cancelSwitch = (contract: string, id: bigint) =>
    cancelTx.run((st) => act(contract, "cancel", [u64(id)], st)).then(() => {
      switches.refresh();
      bal.refresh();
    });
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
              </div>
              <div className="relative">
                <Input aria-label="Amount" value={amount} placeholder="0" onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="pr-24 !text-2xl font-semibold" />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-mute">{P.id}</span>
              </div>
              <AmountHelp room={sellable} value={amount} onPick={setAmount}>
                You have {f7(have, P.qtyDp)} {P.id}{spot && have ? <>, worth about ${f7((have * spot) / S7)}</> : null}.
                {have !== null && sellable !== null && sellable < have && <> Your account can sell {f7(sellable, P.qtyDp)} of it now.</>}
              </AmountHelp>
              {!!qty && spot && <p className="mt-2 text-sm text-mute">{f7(qty, P.qtyDp)} {P.unit} is worth about ${f7((qty * spot) / S7)} now.</p>}
            </div>

            {D.auto_switch && (
              <div>
                <div className="mb-2 text-base font-semibold text-fg">What should happen with the money?</div>
                <div className="flex flex-wrap gap-2">
                  <Chip onClick={() => setInto("")} active={!T}>Keep test dollars</Chip>
                  {REAL_PRODUCTS.filter((x) => x.id !== P.id).map((x) => (
                    <Chip key={x.id} onClick={() => setInto(x.id)} active={T?.id === x.id}>Buy {x.noun}</Chip>
                  ))}
                </div>
                {T && <p className="mt-2 text-xs text-mute">{T.blurb}</p>}
              </div>
            )}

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
            {!T && used.includes("falls") && (
              <Field label={`Sell at most this far below the "falls to" price (%)`} hint="In a sudden drop the pools can pay less than your price. Below this floor the order waits instead of selling.">
                <Input value={floor} onChange={(e) => setFloor(e.target.value)} inputMode="decimal" />
              </Field>
            )}
            {T ? <p className="text-xs text-mute">
              Your price is compared with the {P.source} reference price. The sale and the purchase happen in one transaction: both or neither. Each may be at
              most {SWITCH_SLIP_BPS / 100}% worse than the market price, pool fee included, SIDERIQ&apos;s fee not; otherwise the order waits. Both markets need a live price, so nothing happens while
              one of them is closed. The SIDERIQ order bot checks every 20 seconds. If the bot is down, anyone can execute the order; what is bought can only go to you.
            </p> : <p className="text-xs text-mute">
              &quot;Falls to&quot; follows the {P.source} reference price. That market is closed at weekends, so there is no sale then. &quot;Rises to&quot; follows
              what a pool really pays for your amount, so the pool fee is already covered.{" "}
              The SIDERIQ order bot checks every 20 seconds and sells on the pool that pays the most. If the bot is down, anyone can execute the order; the money can
              only go to you.
            </p>}
          </Advanced>
        </Card>

        <div className="min-w-0 space-y-4">
          <Card title="Your order">
            {!ok ? (
              <p className="text-base text-mute">Enter a price and an amount to see what happens.</p>
            ) : (
              <>
                <div className="space-y-3">
                  {legs.map((l) => T ? (
                    <p key={l.dir} className="text-lg text-fg">
                      If {P.noun} {l.dir === "falls" ? "falls to" : "rises to"} <strong className="tabular-nums">${fpx(l.price)}</strong>, {f7(l.qty, P.qtyDp)} {P.id} is sold and{" "}
                      {T.noun} is bought with the money
                      {toSpot ? <>: about <strong className="tabular-nums">{f7((l.worth * BigInt(10_000 - FEE_BPS) * S7) / (toSpot * 10_000n), T.qtyDp)} {T.id}</strong> at today&apos;s price of ${fpx(toSpot)}</> : null}.
                    </p>
                  ) : (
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
                  <Line k="Fees" v={T ? `SIDERIQ: ${FEE_BPS / 100}%, about $${f7((legs.reduce((a, l) => a + l.worth, 0n) * BigInt(FEE_BPS)) / 10_000n)}. Pools: about 0.3% per trade` : "SIDERIQ: none. Pool: about 0.3%"} />
                </div>
                <p className="mt-3 text-sm text-mute">
                  {T ? `The fee is taken only when the order is carried out. One signature${legs.length > 1 ? " per order" : ""}. The sale and the purchase happen together or not at all.` : `After a sale you no longer own that ${P.noun}.`}
                </p>
              </>
            )}
            {problem && <p className="mt-4 rounded-md bg-warn/10 px-3 py-2.5 text-sm text-warn">{problem}</p>}
            <div className="mt-5">
              {w.canAct ? (
                <Button onClick={place} disabled={!ok || !w.actor || !!problem || tx.busy || !spot || (w.actAs !== "wallet" && !cap.data) || (!!T && !toSpot)}>
                  {tx.busy ? "Working…" : legs.length > 1 ? "Place both orders" : "Place order"}
                </Button>
              ) : ev.address && !ev.stellarDeployed ? (
                <p className="text-sm text-mute">
                  Your {ev.label} has no Stellar account yet, so there is nothing to sell.{" "}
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
            ) : mine.length === 0 && !switches.data?.length ? (
              <Empty>None yet.</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {switches.data?.map((o) => {
                  const [f, t] = [productById(o.terms.from), productById(o.terms.to)];
                  const open = o.status[0] === "Open";
                  return (
                    <li key={`${o.contract}${o.id}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="font-medium text-fg">
                          {f7(o.terms.amount, f?.qtyDp ?? 4)} {o.terms.from} into {o.terms.to} if it {o.terms.above ? "rises" : "falls"} to ${fpx(o.terms.trigger)}
                        </div>
                        <div className="mt-0.5 text-sm text-mute">
                          {o.status[0] === "Done" ? `Sold for ${f7(o.usd)} TESTUSD, bought ${f7(o.received, t?.qtyDp ?? 4)} ${o.terms.to}` : open ? `Waiting · ends ${rel(o.terms.deadline)}` : `${o.status[0]} · ${o.terms.from} returned`}
                        </div>
                      </div>
                      {open ? (
                        <Button kind="ghost" onClick={() => cancelSwitch(o.contract, o.id)} disabled={cancelTx.busy}>Cancel</Button>
                      ) : (
                        <Badge tone={o.status[0] === "Done" ? "ok" : "mute"}>{o.status[0] === "Done" ? "Switched" : o.status[0]}</Badge>
                      )}
                    </li>
                  );
                })}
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
