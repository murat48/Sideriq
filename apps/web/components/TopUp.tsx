"use client";
import Link from "next/link";
import { useState } from "react";
import { Button } from "./ui";
import { requestTestUsd } from "@/lib/onboard";

/** Shown while the account has less TESTUSD than the action needs. */
export function TopUp({ actor, short, onSent }: { actor: string | null; short: boolean; onSent: () => void }) {
  const [drip, setDrip] = useState<string | null>(null);
  return (
    <>
      {short && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-warn">
          <span>Not enough TESTUSD on this account.</span>
          {actor?.startsWith("C") ? (
            <Button kind="ghost" disabled={drip === "…"} onClick={() => {
              setDrip("…");
              requestTestUsd(actor).then(() => (setDrip("5,000 TESTUSD sent to your account."), onSent()), (e: Error) => setDrip(e.message));
            }}>{drip === "…" ? "Sending…" : "Get 5,000 test TESTUSD"}</Button>
          ) : <Link href="/#start" className="font-medium text-accent hover:underline">Get test dollars</Link>}
        </div>
      )}
      {drip && drip !== "…" && <p className="text-sm text-mute">{drip}</p>}
    </>
  );
}
