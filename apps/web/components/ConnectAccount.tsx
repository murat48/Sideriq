"use client";
import { AccountChoice } from "./AccountChoice";
import { Question } from "./Choices";
import { Button } from "./ui";
import { useEvmWallet } from "@/lib/evm";
import { EVM_ACCOUNTS_ENABLED } from "@/lib/evmAccount";
import { useWallet } from "@/lib/wallet";

/** Shown where the final button would be while no account can act yet. */
export function ConnectAccount() {
  const w = useWallet();
  const ev = useEvmWallet();
  return ev.address && EVM_ACCOUNTS_ENABLED && !ev.stellarDeployed ? (
    <Question label="How should your account be protected?">
      <AccountChoice
        normalSub={`Your ${ev.label} key controls it. Nothing extra to keep.`}
        normalAction={
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => ev.createStellarAccount().catch(() => {})} disabled={!!ev.creatingAccount}>
              {ev.creatingAccount ? "Creating…" : "Create my Stellar account"}
            </Button>
            {ev.creatingAccount && <span className="text-xs text-mute">{ev.creatingAccount}</span>}
          </div>
        }
      />
    </Question>
  ) : (
    <Question label="Which account do you want to use?">
      <AccountChoice
        normalSub="Your wallet's own key controls it. Nothing extra to keep."
        normalAction={
          <Button onClick={w.connect} disabled={w.connecting}>
            {w.connecting ? "Connecting…" : "Connect wallet to continue"}
          </Button>
        }
      />
    </Question>
  );
}
