"use client";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AutoPlan, type Goal } from "@/components/AutoPlan";
import { PageHeader } from "@/components/ui";
import { useProduct } from "@/lib/products";

const GOALS: readonly string[] = ["daily", "floor", "bond", "demo"] satisfies Goal[];

/** The Buy page: a plan that buys a little every day. A price floor for each purchase is optional. One day is a single purchase. `?goal=` comes from the home page. */
export default function Buy() {
  const { product: P } = useProduct();
  return (
    <>
      <PageHeader title={`Buy ${P.noun}`} sub={P.fixture ? P.blurb : `A little every day, at the market price. ${P.blurb}`} />
      <Suspense>
        <Plan />
      </Suspense>
    </>
  );
}

function Plan() {
  const g = useSearchParams().get("goal") ?? "";
  // a new answer starts a new form
  return <AutoPlan key={g} goal={GOALS.includes(g) ? (g as Goal) : undefined} />;
}
