"use client";
import { useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import { Button, Card, Field, Input, Select, TxStatus, useAsync, useTx } from "@/components/ui";
import { D } from "@/lib/config";
import { f7, safeP7 } from "@/lib/format";
import { addr, i128 } from "@/lib/stellar";
import { useEvmWallet } from "@/lib/evm";
import { useWallet } from "@/lib/wallet";
import { useAct } from "@/lib/act";
import { accountStatus, addTrustlines, missingTrust } from "@/lib/onboard";
import { DEFAULT_WITHDRAW_LIMITS, evmRecipients, evmSpendLimit, policyWithRecipient } from "@/lib/evmAccount";
import { PRODUCTS } from "@/lib/products";

/** Tokens the account can hold: the products plus TESTUSD. */
const TOKENS: Record<string, string> = { ...Object.fromEntries(PRODUCTS.map((p) => [p.id, p.token])), TESTUSD: D.testusd };
const DP: Record<string, number> = { ...Object.fromEntries(PRODUCTS.map((p) => [p.id, p.qtyDp])), TESTUSD: 2 };
type Tok = string;

/**
 * Moves tokens out of the Ethereum-key or ML-DSA Stellar account to a Stellar wallet the user owns.
 * The account's policy only pays allow-listed recipients, so the first withdrawal to a new wallet
 * adds it to the policy (`set_policy`, a self-call signed with the account's own key) and then transfers.
 */
export function EvmWithdraw({ account, balances, onDone }: { account: string; balances: Record<string, bigint> | null; onDone: () => void }) {
  const w = useWallet();
  const ev = useEvmWallet();
  const act = useAct();
  const tx = useTx();
  const [destInput, setDestInput] = useState("");
  const [token, setToken] = useState<Tok>("TGOLD");
  const [amount, setAmount] = useState("");

  const dest = destInput.trim() || w.address || "";
  const destValid = StrKey.isValidEd25519PublicKey(dest);
  const st = useAsync(async () => (destValid ? accountStatus(dest) : null), [dest, destValid], 30_000);
  const allowed = useAsync(() => evmRecipients(account), [account, tx.busy]);
  const cap = useAsync(() => evmSpendLimit(account, TOKENS[token]), [account, token, tx.busy]);

  const amt = safeP7(amount);
  const bal = balances?.[token] ?? 0n;
  const isAllowed = !!allowed.data?.includes(dest);
  // A token with no limit in the account's policy (products added after the account was made) gets a default limit in the same set_policy.
  const newLimit = cap.data === null && !cap.loading ? DEFAULT_WITHDRAW_LIMITS[token] : undefined;
  const limit = cap.data ?? (newLimit ? { ...newLimit, spentToday: 0n } : null);
  const needPolicy = !isAllowed || !!newLimit;
  const left = limit ? limit.perDay - limit.spentToday : null;
  const problem = !dest
    ? "Connect a Stellar wallet or paste its G… address."
    : !destValid
      ? "Enter a Stellar wallet address (G…)."
      : st.data && !st.data.exists
        ? "This wallet is not active on testnet yet (fund it with test XLM on the home page)."
        : st.data && !st.data.trust[token]
          ? `This wallet cannot hold ${token} yet: it needs a trustline.`
          : amt && amt > bal
            ? `The account holds only ${f7(bal, DP[token])} ${token}.`
            : amt && limit && amt > limit.perTx
              ? `At most ${f7(limit.perTx, DP[token])} ${token} per withdrawal (account policy). Withdraw in parts.`
              : amt && left != null && amt > left
                ? `Daily limit reached: ${f7(left > 0n ? left : 0n, DP[token])} ${token} left today (account policy).`
                : !limit && !cap.loading
                  ? `This account's policy does not allow sending ${token}.`
                  : null;
  const canTrust = destValid && dest === w.address && st.data?.exists && !st.data.trust[token];

  async function withdraw() {
    if (!amt || problem) return;
    const r = await tx.run(async (s) => {
      if (needPolicy) {
        const extra = newLimit ? { token: TOKENS[token], ...newLimit } : undefined;
        await act(account, "set_policy", [await policyWithRecipient(account, dest, extra)], (m) => s("1/2 Update account policy: " + m));
      }
      return act(TOKENS[token], "transfer", [addr(account), addr(dest), i128(amt)], (m) => s((needPolicy ? "2/2 " : "") + "Withdraw: " + m));
    });
    if (r) {
      setAmount("");
      onDone();
      st.refresh();
    }
  }

  return (
    <Card title="Withdraw to my Stellar wallet" className="mt-6">
      <p className="mb-4 text-sm text-mute">
        Move gold or dollars from this account to a Stellar wallet you own. The first time you use a wallet, it is added to the account&apos;s allowed
        recipients{w.actAs === "evm" ? `, and ${ev.label} asks once more` : ""}.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="To (Stellar wallet)" hint={!destInput && w.address ? `Your connected ${w.walletName ?? "Stellar wallet"}` : undefined}>
          <Input value={destInput} placeholder={w.address ?? "G…"} onChange={(e) => setDestInput(e.target.value)} />
        </Field>
        <Field label="Token">
          <Select value={token} onChange={(e) => setToken(e.target.value)}>
            {Object.keys(TOKENS).map((t) => (
              <option key={t} value={t}>
                {t} (balance {f7(balances?.[t] ?? 0n, DP[t])})
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Amount"
          hint={limit ? `Policy: ${f7(limit.perTx, DP[token])} per withdrawal, ${f7(limit.perDay, DP[token])} per day${newLimit ? " (added with this withdrawal)" : ""}` : undefined}
        >
          <div className="flex gap-2">
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
            <Button kind="ghost" onClick={() => setAmount(f7(limit && bal > limit.perTx ? limit.perTx : bal, 7).replace(/,/g, ""))}>
              Max
            </Button>
          </div>
        </Field>
      </div>
      {problem && <p className="mt-3 text-sm text-warn">{problem}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {canTrust && (
          <Button
            kind="ghost"
            disabled={tx.busy}
            onClick={() =>
              tx.run((s) => addTrustlines(w.address!, w.sign, missingTrust(st.data, token === "TGOLDSIM"), s)).then(() => st.refresh())
            }
          >
            Let my wallet hold the test tokens
          </Button>
        )}
        <Button onClick={withdraw} disabled={!amt || !!problem || tx.busy || !st.data}>
          {tx.busy ? "Working…" : needPolicy ? (isAllowed ? "Allow token & withdraw" : "Allow wallet & withdraw") : "Withdraw"}
        </Button>
        {destValid && <span className="text-xs text-mute">{needPolicy ? `Two ${w.actAs === "evm" ? ev.label : "ML-DSA"} signatures: update the account policy, then withdraw.` : "This wallet is already allowed."}</span>}
      </div>
      <TxStatus s={tx} />
    </Card>
  );
}
