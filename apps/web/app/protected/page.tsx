"use client";
import { AutoPlan } from "@/components/AutoPlan";
import { PageHeader } from "@/components/ui";
import { useProduct } from "@/lib/products";

/** The Buy page: a plan that buys a little every day. A price floor for each purchase is optional. One day is a single purchase. */
export default function Buy() {
  const { product: P } = useProduct();
  return (
    <>
      <PageHeader title={`Buy ${P.noun}`} sub={P.fixture ? P.blurb : `A little every day, at the market price. ${P.blurb}`} />
      <AutoPlan />
    </>
  );
}
