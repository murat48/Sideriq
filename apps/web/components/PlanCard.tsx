"use client";
import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { Badge, Button, TxLink, TxStatus, useAsync, useTx } from "./ui";
import { useAct } from "@/lib/act";
import { f7, fpx } from "@/lib/format";
import { apart, priceNow } from "@/lib/price";
import { buyKey, planKey, planTxs, saleKey } from "@/lib/planTx";
import { productById } from "@/lib/products";
import type { Plan, PlanBuyNow } from "@/lib/protocol";
import { u64 } from "@/lib/stellar";

const day = (t: bigint) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const time = (t: bigint) => new Date(Number(t) * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

const S7 = 10_000_000n;
const cents = (v: bigint) => v / 100_000n;
/** Difference of the two amounts as they are shown (in cents), so the three figures always add up. */
function gain(value: bigint, paid: bigint) {
  const d = cents(value) - cents(paid);
  const a = d < 0n ? -d : d;
  const sign = d === 0n ? "" : d < 0n ? "\u2212" : "+";
  return { up: d > 0n, usd: `${sign}$${f7(a * 100_000n)}`, pct: `${sign}${((Number(a) / Number(cents(paid))) * 100).toFixed(1)}%` };
}

function Figure({ label, value, note, tone = "text-fg" }: { label: string; value: string; note?: ReactNode; tone?: string }) {
  return (
    <div>
      <dt className="text-sm text-mute">{label}</dt>
      <dd className={`mt-0.5 text-2xl font-semibold tabular-nums ${tone}`}>{value}</dd>
      {note && <dd className="text-sm tabular-nums text-mute">{note}</dd>}
    </div>
  );
}

/**
 * One auto-buy plan: what was paid, what it is worth now, when it buys next, and the button that ends it.
 * `compact` is the row used in lists: the same facts in two lines, the rest under "Details".
 */
export const STOPPED = "Your plan is stopped. The money it had not used is back on your account.";

export function PlanCard({ plan: p, onChange, onStopped, compact = false }: { plan: Plan & { buys: PlanBuyNow[] }; onChange: () => void; onStopped?: (hash: string) => void; compact?: boolean }) {
  const act = useAct();
  const tx = useTx();
  const P = productById(p.instrument);
  const active = p.status[0] === "Active";
  const test = p.terms.interval < 86_400n;
  const late = Date.now() / 1000 - Number(p.next_run);
  const px = useAsync(() => priceNow(p.instrument), [p.instrument], 30_000).data;
  const T = p.terms.then_buy ? productById(p.terms.then_buy) : undefined;
  const pxT = useAsync(async () => (T ? priceNow(T.id) : null), [T?.id], 30_000).data;
  const sum = (f: (b: PlanBuyNow) => bigint) => p.buys.reduce((a, b) => a + f(b), 0n);
  const total = sum((b) => b.received);
  const paid = sum((b) => b.spent);
  const premium = sum((b) => b.premium);
  const fee = sum((b) => b.fee);
  // a purchase is worth what was bought with its sale, else what the sale brought, else the metal at today's price, plus what its guarantee paid
  const worth = (b: PlanBuyNow) => (b.bought > 0n && pxT ? (b.bought * pxT.price) / S7 : b.sold > 0n ? b.sold : px ? (b.received * px.price) / S7 : null);
  const open = p.buys.some((b) => b.sold === 0n);
  const guarded = p.buys.filter((b) => b.sold === 0n && b.position > 0n && Number(b.expiry) > Date.now() / 1000);
  const floor = guarded.reduce((a, b) => a + (b.received * b.strike) / S7, 0n);
  const value = open && !px ? null : sum((b) => (worth(b) ?? 0n) + b.paid);
  const g = value !== null && paid > 0n ? gain(value, paid) : null;
  const stop = () => tx.run((st) => act(p.contract, "stop", [u64(p.id)], st)).then((r) => { if (r) onStopped?.(r.hash); onChange(); });
  // the transactions behind the card; looked up again when a purchase or a sale is added, and while one is still missing
  const settled = p.buys.filter((b) => b.sold > 0n).length;
  const lacking = useRef(true);
  const txs = useAsync(async () => (lacking.current ? planTxs(p.owner) : null), [p.contract, p.id, p.buys.length, settled], 60_000);
  const known = useRef<Record<string, string>>({});
  if (txs.data) known.current = txs.data;
  const madeBy = known.current[planKey(p.contract, p.id)];
  const boughtBy = (b: PlanBuyNow) => known.current[buyKey(p.contract, p.id, b.at)];
  const soldBy = (b: PlanBuyNow) => (b.sold > 0n ? known.current[saleKey(b.order, !!T)] : undefined);
  lacking.current = !madeBy || p.buys.some((b) => !boughtBy(b) || (b.sold > 0n && !soldBy(b)));
  const links = (list: [string, string | undefined][]) => {
    const found = list.filter((x): x is [string, string] => !!x[1]);
    return found.length > 0 && (
      <span className="block text-mute">
        {found.map(([label, hash], i) => <Fragment key={label}>{i > 0 && " · "}{label} <TxLink hash={hash} /></Fragment>)}
      </span>
    );
  };
  const buyLinks = (b: PlanBuyNow): [string, string | undefined][] => [["Purchase:", boughtBy(b)], [T ? `Sale and ${T.id} purchase:` : "Sale:", soldBy(b)]];
  // while a purchase is under way, look every 5 seconds so that it shows as soon as it is made
  const buying = active && late >= 0 && late < 120;
  const reload = useRef(onChange);
  reload.current = onChange;
  useEffect(() => {
    if (!buying) return;
    const t = setInterval(() => reload.current(), 5_000);
    return () => clearInterval(t);
  }, [buying]);
  const next = late < 0 ? `Next purchase ${time(p.next_run)}`
    : late < 120 ? "Buying now. This usually takes one or two minutes."
      : p.terms.with_put === false ? "Waiting for a live market price and a pool close to it. It buys as soon as both are there."
        : "Waiting for a live market price and a price floor that fits. It buys as soon as both are there.";

  const title = `$${f7(p.terms.daily, 0)} of ${P?.noun ?? p.instrument} ${p.terms.runs === 1 ? "once" : test ? `every ${Number(p.terms.interval) / 60} minutes` : "every day"}`;
  const target = p.terms.take_profit_bps > 0 ? `+${p.terms.take_profit_bps / 100}%` : null;
  const allSold = !active && p.buys.length > 0 && !open;
  const got = sum((b) => b.bought); // of the second asset
  const priced = got > 0n && !!pxT; // its price is known, so the plan is worth what was bought, not what the sale brought
  const goal = target && allSold ? (T ? `Sold at ${target}, and ${T.noun} bought with the money, in one transaction.` : `Sold at ${target}.`) : target && (T ? `At ${target} it is sold and ${T.noun} bought with the money.` : `At ${target} it is sold.`);
  const costs = p.buys.length > 0 && (
    <p className="mt-3 text-sm tabular-nums text-mute">
      {guarded.length > 0 && <>Price floor: at least ${f7(floor)} {guarded.length === 1 ? `on ${day(guarded[0].expiry)}` : "in total, each purchase on its own date"}. </>}
      {premium > 0n ? <>You paid ${f7(premium)} of the total for {p.buys.length === 1 ? "the price floor" : "the price floors"}{fee > 0n && <> and ${f7(fee)} as SIDERIQ&apos;s fee</>}.</>
        : fee > 0n && <>${f7(fee)} of the total was SIDERIQ&apos;s fee.</>}
      {open && px?.chain && apart(px) && <> The testnet contracts use ${fpx(px.chain)} per {P?.unit}, so a sale here would bring about that.</>}
    </p>
  );
  const purchases = (
    <ul className="mt-2 divide-y divide-line">
      {p.buys.toReversed().map((b) => (
        <li key={String(b.at)} className="py-2 tabular-nums">
          <span className="flex justify-between gap-3 text-fg"><span>{time(b.at)}</span><span>${f7(b.spent)} for {f7(b.received, P?.qtyDp ?? 4)} {p.instrument}</span></span>
          <span className="block text-mute">Bought at ${f7(((b.spent - b.premium - b.fee) * S7) / b.received)} per {P?.unit}{worth(b) !== null && <> · {b.sold > 0n ? "sold for" : "now worth"} ${f7(b.sold > 0n ? b.sold : worth(b))}</>}{b.bought > 0n && <>, turned into {f7(b.bought, T?.qtyDp ?? 2)} {p.terms.then_buy}</>}{b.paid > 0n && <> · price floor paid ${f7(b.paid)}</>}</span>
          {b.position > 0n ? (
            <span className="block text-mute">
              Worth at least ${f7((b.received * b.strike) / 10_000_000n)} on {day(b.expiry)} (${fpx(b.strike)} per {P?.unit}){b.order > 0n && target && <>, to be sold at {target}{T && <>, then {T.id}</>}</>}
            </span>
          ) : b.order > 0n && b.sold === 0n && target && <span className="block text-mute">To be sold at {target}{T && <>, then {T.id}</>}</span>}
          {(compact || p.buys.length > 1) && links(buyLinks(b))}
        </li>
      ))}
    </ul>
  );

  if (compact)
    return (
      <section className="py-4" aria-label={`Plan ${p.id}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="font-medium tabular-nums text-fg">Buys {title}</h3>
            <p className="mt-0.5 text-sm tabular-nums text-mute">
              {p.runs_done} of {p.terms.runs} done{active ? <> · {next}</> : p.status[0] === "Done" ? " · finished" : " · stopped, the rest was returned"}
            </p>
            {active && goal && <p className="mt-0.5 text-sm text-mute">{goal}</p>}
            {p.buys.length > 0 && (
              <p className="mt-0.5 text-sm tabular-nums text-mute">
                Paid ${f7(paid)}{value === null ? " · no price right now" : <> · {allSold && !priced ? `sold for $${f7(value)}` : `worth $${f7(value)} now`}{T && got > 0n && allSold && <> as {f7(got, T.qtyDp)} {T.id}</>}{g && <> · <span className={g.up ? "text-ok" : "text-fg"}>{g.usd}</span></>}</>}
              </p>
            )}
          </div>
          {active && <Button kind="ghost" onClick={stop} disabled={tx.busy}>{tx.busy ? "Stopping…" : "Stop"}</Button>}
        </div>
        {(p.buys.length > 0 || active) && (
          <details className="mt-1 text-sm">
            <summary className="cursor-pointer font-medium text-accent">Details</summary>
            {active && <p className="mt-2 tabular-nums text-mute">${f7(p.remaining)} is still in the plan. Stop returns it to you.</p>}
            {costs}
            {madeBy && <p className="mt-2">{links([["Plan signed:", madeBy]])}</p>}
            {p.buys.length > 0 && purchases}
          </details>
        )}
        <TxStatus s={tx} />
      </section>
    );

  return (
    <section className="rounded-xl bg-panel p-5" aria-label={`Plan ${p.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold tabular-nums text-fg">
            {title}
          </h3>
          {goal && <p className="mt-0.5 text-sm text-fg">{goal}</p>}
          <p className="mt-0.5 text-sm text-mute">{active ? next : p.status[0] === "Done" ? (p.terms.runs === 1 ? `Bought ${p.buys[0] ? time(p.buys[0].at) : ""}` : "All purchases are made") : "Stopped, the rest of the deposit was returned"}</p>
        </div>
        {active ? <Button kind="ghost" onClick={stop} disabled={tx.busy}>{tx.busy ? "Stopping…" : "Stop and get the rest back"}</Button> : <Badge tone={p.status[0] === "Done" ? "ok" : "mute"}>{allSold ? "Sold" : p.status[0]}</Badge>}
      </div>
      {p.buys.length > 0 && (
        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3">
          <Figure label="You paid" value={`$${f7(paid)}`} note={`${f7(total, P?.qtyDp ?? 4)} ${p.instrument}`} />
          <Figure label={allSold && !priced ? "Sold for" : "Worth now"} value={value === null ? "\u2014" : `$${f7(value)}`} note={allSold && T && got > 0n ? priced ? `${f7(got, T.qtyDp)} ${T.id}, sold for $${f7(sum((b) => b.sold))}` : `turned into ${f7(got, T.qtyDp)} ${T.id}` : value === null ? "no price right now" : !open || !px ? undefined : px.from === "pools" ? "at the pool price" : px.from === "market" ? "at the market price" : undefined} />
          <Figure label="Profit or loss" value={g?.usd ?? "\u2014"} tone={g?.up ? "text-ok" : "text-fg"} note={g?.pct} />
        </dl>
      )}
      {costs}
      {p.terms.runs > 1 && <div className="mt-5 flex gap-1" aria-hidden>
        {Array.from({ length: p.terms.runs }, (_, i) => <div key={i} className={`h-2 flex-1 rounded-full ${i < p.runs_done ? "bg-accent" : "bg-line"}`} />)}
      </div>}
      <p className="mt-2 text-sm tabular-nums text-mute">
        {p.runs_done} of {p.terms.runs} purchase{p.terms.runs === 1 ? "" : "s"}{active && <> · ${f7(p.remaining)} still in the plan</>}
        {test && <> · test interval</>}
      </p>
      {/* a single purchase shows everything here; with more, each one has its own links in the list below */}
      <p className="mt-2 text-sm">{links([["Plan signed:", madeBy], ...(p.buys.length === 1 ? buyLinks(p.buys[0]) : [])])}</p>
      {p.buys.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-medium text-accent">{p.terms.with_put === false ? "Each purchase" : "Each purchase and its price floor"}</summary>
          {purchases}
        </details>
      )}
      <TxStatus s={tx} />
    </section>
  );
}
