"use client";
import { useState } from "react";
import { Button, useAsync } from "./ui";
import { accountStatus, addTrustlines, friendbot, missingTrust, requestTestUsd } from "@/lib/onboard";
import { useWallet } from "@/lib/wallet";

/**
 * On every page, while the connected Stellar wallet's account cannot order yet: what is missing and the one button that
 * fixes it. Without test XLM, the token permissions and test dollars every order would fail or stay switched off.
 */
export function WalletSetup() {
  const w = useWallet();
  const who = w.actAs === "wallet" ? w.address : null;
  const st = useAsync(async () => (who ? { who, s: await accountStatus(who) } : null), [who], 20_000);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = st.data?.who === who ? st.data?.s : null;
  if (!who || !s) return null;
  const missing = missingTrust(s);
  const name = w.walletName ?? "wallet";
  const step =
    !s.exists || s.xlm < 5
      ? { n: 1, text: `Your ${name} account is not active on testnet yet, so it cannot order.`, label: "Activate", run: () => friendbot(who) }
      : missing.length
        ? { n: 2, text: `Your ${name} account cannot hold the test tokens yet. One signature allows them.`, label: "Add tokens", run: () => addTrustlines(who, w.sign, missing) }
        : s.testusd < 1 && s.tgold === 0
          ? { n: 3, text: `Your ${name} account has no test dollars to order with.`, label: "Get test dollars", run: () => requestTestUsd(who) }
          : null;
  if (!step) return null;
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      await step.run();
      await st.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-setup className="border-b border-warn/30 bg-warn/10 px-4 py-3 text-warn">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 text-sm sm:px-2">
        <span className="font-medium">{step.text} <span className="font-normal">Step {step.n} of 3.</span></span>
        <Button onClick={go} disabled={busy}>{busy ? (step.n === 2 ? `Confirm in ${name}…` : "Working…") : step.label}</Button>
        {err && <span className="text-bad">{err}</span>}
      </div>
    </div>
  );
}
