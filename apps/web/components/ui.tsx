"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { accountUrl, txUrl } from "@/lib/config";
import { fpx } from "@/lib/format";

export function Card({ title, children, right, className = "" }: { title?: ReactNode; children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-xl bg-panel p-5 has-[table]:overflow-x-auto sm:p-6 ${className}`}>
      {(title || right) && (
        <header className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="display text-lg text-fg">{title}</h2>}
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 border-t-2 border-line pt-3">
      <div className="text-sm text-mute">{label}</div>
      <div className="mt-0.5 text-2xl font-semibold tabular-nums text-fg">{value}</div>
      {sub && <div className="mt-1 text-xs text-mute">{sub}</div>}
    </div>
  );
}

const BADGE: Record<string, string> = {
  testnet: "border-accent/40 text-accent",
  fixture: "border-gold/50 text-gold",
  ok: "border-ok/40 text-ok",
  warn: "border-warn/50 text-warn",
  bad: "border-bad/50 text-bad",
  mute: "border-line text-mute",
};
export function Badge({ tone = "mute", children, title }: { tone?: keyof typeof BADGE; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center rounded border px-1.5 py-0.5 text-xs font-medium ${BADGE[tone]}`}>
      {children}
    </span>
  );
}

export function Button({
  children,
  onClick,
  disabled,
  kind = "primary",
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  kind?: "primary" | "ghost" | "danger";
  type?: "button" | "submit";
}) {
  const k =
    kind === "primary"
      ? "bg-accent text-paper hover:bg-accent-deep"
      : kind === "danger"
        ? "border border-bad/50 text-bad hover:bg-bad/10"
        : "border border-line text-accent hover:border-accent/60";
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`shrink-0 rounded-md px-3.5 py-2 text-sm font-semibold sm:px-4 transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${k}`}>
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-fg">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-1 block text-xs text-mute">{hint}</span>}
    </label>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`w-full rounded-md border border-line bg-field px-3 py-2.5 text-base tabular-nums text-fg outline-none focus:border-accent/70 ${props.className ?? ""}`} />;
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className="w-full rounded-md border border-line bg-field px-3 py-2.5 text-base text-fg outline-none focus:border-accent/70" />;
}

export function Addr({ a, n = 6 }: { a?: string | null; n?: number }) {
  if (!a) return <span className="text-mute">—</span>;
  return (
    <a href={accountUrl(a)} target="_blank" rel="noreferrer" className="font-mono text-accent hover:underline" title={a}>
      {a.slice(0, n)}…{a.slice(-4)}
    </a>
  );
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a href={txUrl(hash)} target="_blank" rel="noreferrer" className="font-mono text-accent hover:underline">
      {hash.slice(0, 10)}…
    </a>
  );
}

/** Async data hook with manual refresh and optional polling. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], pollMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  // a slow answer to an older question (another product, say) must not replace a newer one
  const seq = useRef({ asked: 0, shown: 0 });
  const run = useCallback(async () => {
    const n = ++seq.current.asked;
    const newest = () => n > seq.current.shown && !!(seq.current.shown = n);
    setLoading(true);
    try {
      const v = await fnRef.current();
      if (newest()) {
        setData(v);
        setError(null);
      }
    } catch (e) {
      if (newest()) setError((e as Error).message);
    } finally {
      if (n === seq.current.asked) setLoading(false);
    }
  }, []);
  useEffect(() => {
    run();
    if (!pollMs) return;
    const t = setInterval(run, pollMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, loading, refresh: run };
}

export interface TxState {
  busy: boolean;
  status: string | null;
  error: string | null;
  hash: string | null;
}

/** Runs a write, exposing progress, the final hash, or a readable error. */
export function useTx() {
  const [s, setS] = useState<TxState>({ busy: false, status: null, error: null, hash: null });
  const run = useCallback(async <R extends { hash: string }>(f: (onStatus: (m: string) => void) => Promise<R>): Promise<R | null> => {
    setS({ busy: true, status: "Preparing…", error: null, hash: null });
    try {
      const r = await f((m) => setS((p) => ({ ...p, status: m })));
      setS({ busy: false, status: "Confirmed", error: null, hash: r.hash });
      return r;
    } catch (e) {
      setS({ busy: false, status: null, error: (e as Error).message, hash: null });
      return null;
    }
  }, []);
  return { ...s, run };
}

export function TxStatus({ s }: { s: TxState }) {
  if (!s.busy && !s.status && !s.error) return null;
  return (
    <div className="mt-3 rounded-md border border-line bg-field px-3 py-2.5 text-base">
      {s.busy && <span className="text-accent">{s.status}</span>}
      {!s.busy && s.hash && (
        <span className="text-ok">
          Confirmed · <TxLink hash={s.hash} />
        </span>
      )}
      {s.error && <span className="break-words text-bad">{s.error}</span>}
    </div>
  );
}

/** Collapsed-by-default section for technical settings and details. */
export function Advanced({ title = "Advanced", children, defaultOpen = false }: { title?: string; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group mt-5 border-t border-line">
      <summary className="flex cursor-pointer list-none items-center justify-between py-3 text-sm font-medium text-mute hover:text-accent">
        {title}
        <span className="transition group-open:rotate-90">›</span>
      </summary>
      <div className="space-y-4 pb-2 pt-1">{children}</div>
    </details>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line p-6 text-center text-sm text-mute">{children}</div>;
}

/** Shown when the pool sells well above the reference price: the buyer starts with that loss. */
export function PriceGap({ price, reference, unit }: { price: bigint; reference?: bigint | null; unit: string }) {
  if (!reference || price * 100n < reference * 102n) return null;
  const pct = Number(((price - reference) * 1000n) / reference) / 10;
  return (
    <p className="rounded-md bg-warn/10 px-3 py-2.5 text-sm text-warn">
      This pool charges ${fpx(price)} per {unit}, {pct}% above the ${fpx(reference)} market price. You start with that loss, and the protection does not cover it.
    </p>
  );
}

export function PageHeader({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="display text-3xl text-fg">{title}</h1>
        {sub && <p className="mt-2 max-w-2xl text-base text-mute">{sub}</p>}
      </div>
      {right}
    </div>
  );
}
