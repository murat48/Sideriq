"use client";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PageHeader, useAsync } from "@/components/ui";
import { CoverSomebody } from "@/components/CoverSomebody";
import { MarketClosed } from "@/components/MarketClosed";
import { ProtectMine } from "@/components/ProtectMine";
import { D } from "@/lib/config";
import { fpx } from "@/lib/format";
import { allDeals } from "@/lib/gains";
import { ProductPicker, useProduct } from "@/lib/products";
import { allOffers, spotPrice } from "@/lib/protocol";
import { balance } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

/** `/options` protects what somebody owns, `/options?sell=1` takes the other side. */
export default function Page() {
  return (
    <Suspense>
      <Options />
    </Suspense>
  );
}

function Options() {
  const covering = useSearchParams().has("sell");
  const w = useWallet();
  const { product: P } = useProduct();
  const offers = useAsync(allOffers, [], 20_000);
  const deals = useAsync(allDeals, [], 20_000);
  const latest = useAsync(async () => ({ id: P.id, price: (await spotPrice(P.id).catch(() => null))?.price ?? null }), [P.id], P.fixture ? 10_000 : 30_000);
  const spot = latest.data?.id === P.id ? latest.data.price : null; // never the price of the product shown before
  const bal = useAsync(async () => (w.actor ? balance(D.testusd, w.actor) : null), [w.actor], 20_000);
  const own = useAsync(async () => (w.actor ? { id: P.id, v: await balance(P.token, w.actor) } : null), [w.actor, P.id], 30_000);
  const reload = () => Promise.all([offers.refresh(), deals.refresh()]);
  const done = () => { void reload(); bal.refresh(); own.refresh(); };
  const usd = bal.data ?? null;

  return (
    <>
      <PageHeader title="Price floors" sub="The owner can lose only a set amount and keeps the first part of a gain. Everything above it is shared half and half with the person who protects them. Nobody pays a fee." />
      <nav aria-label="What do you want to do?" className="mb-6 grid gap-3 sm:grid-cols-2">
        <Role href="/options" active={!covering} title={`I have ${P.noun}`} text="Protect it: lose only a set amount, whatever happens." />
        <Role href="/options?sell=1" active={covering} title="I have dollars" text={`Earn with them: get half of a large gain, pay for a large fall.`} />
      </nav>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ProductPicker fixtures />
        <span className="text-sm text-mute">Now {spot ? `$${fpx(spot)}` : "no live price"}{P.fixture && ", simulated"}</span>
      </div>
      <MarketClosed />
      {covering
        ? <CoverSomebody key={P.id} product={P} price={spot} offers={offers.data} deals={deals.data} usd={usd} onDone={done} />
        : <ProtectMine key={P.id} product={P} deals={deals.data} error={deals.error} spot={spot} owned={own.data?.id === P.id ? own.data.v : null} refresh={deals.refresh} onDone={done} />}
    </>
  );
}

function Role({ href, active, title, text }: { href: string; active: boolean; title: string; text: string }) {
  return (
    <Link href={href} scroll={false} aria-current={active ? "page" : undefined} className={`rounded-xl border-2 bg-panel p-5 ${active ? "border-accent" : "border-transparent hover:border-line"}`}>
      <span className="block text-xl font-semibold text-fg">{title}</span>
      <span className="mt-1 block text-base text-mute">{text}</span>
    </Link>
  );
}
