"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { accountUrl, txUrl } from "@/lib/config";

export function Card({ title, children, right, className = "" }: { title?: ReactNode; children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-line bg-panel p-5 ${className}`}>
      {(title || right) && (
        <header className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="text-sm font-semibold uppercase tracking-wider text-ice">{title}</h2>}
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-ink/60 p-4">
      <div className="text-xs uppercase tracking-wider text-mute">{label}</div>
      <div className="mt-1 font-mono text-xl text-white">{value}</div>
      {sub && <div className="mt-1 text-xs text-mute">{sub}</div>}
    </div>
  );
}

const BADGE: Record<string, string> = {
  testnet: "border-ice/40 text-ice",
  fixture: "border-gold/50 text-gold",
  ok: "border-emerald-400/40 text-emerald-300",
  warn: "border-amber-400/50 text-amber-300",
  bad: "border-rose-400/50 text-rose-300",
  mute: "border-line text-mute",
};
export function Badge({ tone = "mute", children, title }: { tone?: keyof typeof BADGE; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${BADGE[tone]}`}>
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
      ? "bg-ice text-ink hover:bg-white"
      : kind === "danger"
        ? "border border-rose-400/50 text-rose-300 hover:bg-rose-400/10"
        : "border border-line text-ice hover:border-ice/60";
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${k}`}>
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs uppercase tracking-wider text-mute">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-1 block text-xs text-mute">{hint}</span>}
    </label>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`w-full rounded-md border border-line bg-ink px-3 py-2 font-mono text-sm text-white outline-none focus:border-ice/70 ${props.className ?? ""}`} />;
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className="w-full rounded-md border border-line bg-ink px-3 py-2 text-sm text-white outline-none focus:border-ice/70" />;
}

export function Addr({ a, n = 6 }: { a?: string | null; n?: number }) {
  if (!a) return <span className="text-mute">—</span>;
  return (
    <a href={accountUrl(a)} target="_blank" rel="noreferrer" className="font-mono text-ice hover:underline" title={a}>
      {a.slice(0, n)}…{a.slice(-4)}
    </a>
  );
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a href={txUrl(hash)} target="_blank" rel="noreferrer" className="font-mono text-ice hover:underline">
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
  const run = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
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
    <div className="mt-3 rounded-md border border-line bg-ink/70 px-3 py-2 text-sm">
      {s.busy && <span className="text-ice">{s.status}</span>}
      {!s.busy && s.hash && (
        <span className="text-emerald-300">
          Confirmed · <TxLink hash={s.hash} />
        </span>
      )}
      {s.error && <span className="break-words text-rose-300">{s.error}</span>}
    </div>
  );
}

/** Collapsed-by-default section for technical settings and details. */
export function Advanced({ title = "Advanced", children, defaultOpen = false }: { title?: string; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group mt-4 rounded-lg border border-line bg-ink/40">
      <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium uppercase tracking-wider text-mute hover:text-ice">
        {title}
        <span className="transition group-open:rotate-90">›</span>
      </summary>
      <div className="space-y-3 border-t border-line px-3 py-3">{children}</div>
    </details>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed border-line p-6 text-center text-sm text-mute">{children}</div>;
}

export function PageHeader({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold text-white">{title}</h1>
        {sub && <p className="mt-1 max-w-3xl text-sm text-mute">{sub}</p>}
      </div>
      {right}
    </div>
  );
}
