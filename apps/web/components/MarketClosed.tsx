"use client";
import { useEffect, useState } from "react";
import { expiryOn } from "@sideriq/sdk";
import { productById, useProduct } from "@/lib/products";

/** On days without market prices: real orders wait, and Demo gold (FIXTURE, testnet only) can be tried instead. */
export function MarketClosed() {
  const { product: P, setProduct } = useProduct();
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    const now = new Date();
    setClosed(new Date(expiryOn(now.getTime() / 1000) * 1000).getUTCDate() !== now.getUTCDate());
  }, []);
  if (!closed || P.fixture || !productById("TGOLDSIM")) return null;
  return (
    <p className="mb-4 rounded-md bg-warn/10 px-3 py-2.5 text-sm text-warn">
      The markets are closed today, so orders may wait until they open. To see everything run now, use{" "}
      <button onClick={() => setProduct("TGOLDSIM")} className="font-semibold underline">demo gold with a simulated price</button>.
    </p>
  );
}
