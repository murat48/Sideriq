"use client";
import { AutoPlan } from "@/components/AutoPlan";
import { PageHeader } from "@/components/ui";
import { useProduct } from "@/lib/products";

/** The Buy page: a plan that buys a little every day, each purchase with its guaranteed price. One day is a single purchase. */
export default function Buy() {
  const { product: P } = useProduct();
  return (
    <>
      <PageHeader title={`Buy ${P.noun}`} sub={`A little every day, each purchase with its own guaranteed price. ${P.blurb}`} />
      <AutoPlan />
    </>
  );
}
