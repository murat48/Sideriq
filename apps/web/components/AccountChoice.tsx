"use client";
import { useRef, useState, type ReactNode } from "react";
import { Button, TxStatus, useTx } from "./ui";
import { Choice } from "./Choices";
import { createSmartAccount, downloadKeyFile, readKeyFile } from "@/lib/smartAccount";
import { useWallet } from "@/lib/wallet";

/**
 * How is my account protected? The normal way (the wallet's own key, nothing extra to keep)
 * or ML-DSA-65 (a post-quantum signature; the user must keep the key file).
 */
export function AccountChoice({ normalSub, normalAction }: { normalSub: ReactNode; normalAction?: ReactNode }) {
  const w = useWallet();
  const [mldsa, setMldsa] = useState(false);
  if (w.smartPending) return <KeyBackup />;
  return (
    <div className="w-full">
      <div className="space-y-2" role="radiogroup" aria-label="How to protect your account">
        <Choice selected={!mldsa} onSelect={() => setMldsa(false)} title="Normal account" sub={normalSub} />
        <Choice
          selected={mldsa}
          onSelect={() => setMldsa(true)}
          title="Protect my account with ML-DSA"
          sub="Signed with a post-quantum signature. You get a key file and must keep it."
        />
      </div>
      {mldsa ? <div className="mt-3"><CreateMlDsa /></div> : normalAction && <div className="mt-3">{normalAction}</div>}
    </div>
  );
}

/** Creates the ML-DSA account, or restores it from a key file. No wallet is needed. */
export function CreateMlDsa() {
  const w = useWallet();
  const tx = useTx();
  const file = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  async function restore(f: File | undefined) {
    if (!f) return;
    setErr(null);
    setReading(true);
    try {
      if (f.size > 100_000) throw new Error("This is not a SIDERIQ key file.");
      w.setSmart(await readKeyFile(await f.text()));
      w.setActAs("smart");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setReading(false);
      if (file.current) file.current.value = "";
    }
  }

  return (
    <div>
      <p className="text-sm text-warn">If you lose the key file and clear this browser, nobody can open the account again, including us.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          disabled={tx.busy || reading}
          onClick={() =>
            tx.run(async (st) => {
              const r = await createSmartAccount(w.address ? { source: w.address, sign: w.sign } : null, st);
              w.setSmart(r.stored);
              return { hash: r.hash };
            })
          }
        >
          {tx.busy ? "Creating…" : "Create my ML-DSA account"}
        </Button>
        <button type="button" onClick={() => file.current?.click()} disabled={tx.busy || reading} className="text-sm font-medium text-accent hover:underline">
          {reading ? "Checking the file…" : "I already have a key file"}
        </button>
        <input ref={file} type="file" accept=".json,application/json" className="hidden" aria-label="Key file" onChange={(e) => restore(e.target.files?.[0])} />
      </div>
      {err && <p className="mt-2 text-sm text-bad">{err}</p>}
      <TxStatus s={tx} />
    </div>
  );
}

/** The account exists but is not used until its key file is saved. */
export function KeyBackup() {
  const w = useWallet();
  const [saved, setSaved] = useState(false);
  const [sure, setSure] = useState(false);
  if (!w.smart) return null;
  return (
    <div className="w-full rounded-lg border-2 border-accent bg-field p-4">
      <div className="text-base font-semibold text-fg">Save your key file</div>
      <p className="mt-1 text-sm text-mute">
        Your ML-DSA account is ready. This file is the only way to open it on another browser. Anyone who has the file controls the account, so keep it private.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          kind={saved ? "ghost" : "primary"}
          onClick={() => {
            downloadKeyFile(w.smart!);
            setSaved(true);
          }}
        >
          {saved ? "Download again" : "Download key file"}
        </Button>
      </div>
      {saved && (
        <>
          <label className="mt-4 flex cursor-pointer items-start gap-2 text-sm text-fg">
            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--color-accent)]" />
            I saved the file somewhere safe. I understand that it cannot be replaced.
          </label>
          <div className="mt-3">
            <Button onClick={w.confirmBackup} disabled={!sure}>Use my ML-DSA account</Button>
          </div>
        </>
      )}
    </div>
  );
}
