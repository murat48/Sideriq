"use client";
import { AutoPlan } from "@/components/AutoPlan";
import { PageHeader } from "@/components/ui";
import { useProduct } from "@/lib/products";

/** The Buy page: a plan that buys a little every day. Each purchase also gets a guarantee, because the auto-buy contract requires one. One day is a single purchase. */
export default function Buy() {
  const { product: P } = useProduct();
  return (
    <>
      <PageHeader title={`Buy ${P.noun}`} sub={`A little every day, at the market price. ${P.blurb}`} />
      <AutoPlan />
    </>
  );
}
