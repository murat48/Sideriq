"use client";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PageHeader, useAsync } from "@/components/ui";
import { CoverSomebody } from "@/components/CoverSomebody";
import { DealHistory } from "@/components/DealHistory";
import { MarketClosed } from "@/components/MarketClosed";
import { ProtectMine } from "@/components/ProtectMine";
import { D } from "@/lib/config";
import { fpx } from "@/lib/format";
import { allDeals } from "@/lib/gains";
import { ProductPicker, useProduct } from "@/lib/products";
import { spotPrice } from "@/lib/protocol";
import { balance } from "@/lib/stellar";
import { useWallet } from "@/lib/wallet";

/** `/options` limits the loss of an owner, `/options?sell=1` takes the other side. */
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
  const deals = useAsync(allDeals, [], 20_000);
  const latest = useAsync(async () => ({ id: P.id, price: (await spotPrice(P.id).catch(() => null))?.price ?? null }), [P.id], P.fixture ? 10_000 : 30_000);
  const spot = latest.data?.id === P.id ? latest.data.price : null; // never the price of the product shown before
  const bal = useAsync(async () => (w.actor ? balance(D.testusd, w.actor) : null), [w.actor], 20_000);
  const own = useAsync(async () => (w.actor ? { id: P.id, v: await balance(P.token, w.actor) } : null), [w.actor, P.id], 30_000);
  const done = () => Promise.all([deals.refresh(), bal.refresh(), own.refresh()]);
  const usd = bal.data ?? null;

  return (
    <>
      <PageHeader title="Price floors" sub="For gold you will turn into dollars soon. Limit your loss and share a large gain, or share every gain and loss half and half. Nobody pays a fee." />
      <nav aria-label="What do you want to do?" className="mb-6 grid gap-3 sm:grid-cols-2">
        <Role href="/options" active={!covering} title={`I have ${P.noun}`} text="Share the risk until I sell it." />
        <Role href="/options?sell=1" active={covering} title="I have dollars" text="Take a part of somebody's risk, and of their gain." />
      </nav>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ProductPicker fixtures />
        <span className="text-sm text-mute">Now {spot ? `$${fpx(spot)}` : "no live price"}{P.fixture && ", simulated"}</span>
      </div>
      <MarketClosed />
      {covering
        ? <CoverSomebody key={P.id} product={P} deals={deals.data} error={deals.error} spot={spot} usd={usd} refresh={deals.refresh} onDone={done} />
        : <ProtectMine key={P.id} product={P} deals={deals.data} spot={spot} owned={own.data?.id === P.id ? own.data.v : null} onDone={done} />}
      <DealHistory key={`h${P.id}`} product={P} deals={deals.data} who={w.actor} spot={spot} />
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
