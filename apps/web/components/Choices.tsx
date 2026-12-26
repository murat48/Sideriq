"use client";
import type { ReactNode } from "react";

/** One selectable row: what it does on the left, what it costs on the right. */
export function Choice({ selected, onSelect, title, sub, side, disabled }: {
  selected: boolean;
  onSelect: () => void;
  title: ReactNode;
  sub?: ReactNode;
  side?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      disabled={disabled}
      className={`flex w-full items-center gap-3 rounded-lg border-2 bg-field p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${selected ? "border-accent" : "border-transparent hover:border-line"}`}
    >
      <span className={`h-3.5 w-3.5 shrink-0 rounded-full border ${selected ? "border-accent bg-accent" : "border-line"}`} />
      <span className="min-w-0 flex-1">
        <span className="block text-base font-medium tabular-nums text-fg">{title}</span>
        {sub && <span className="mt-0.5 block text-sm tabular-nums text-mute">{sub}</span>}
      </span>
      {side && <span className="shrink-0 text-right text-sm tabular-nums text-fg">{side}</span>}
    </button>
  );
}

export function Chip({ children, onClick, disabled, active }: { children: ReactNode; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md px-3 py-1.5 text-sm font-medium tabular-nums disabled:opacity-45 ${active ? "bg-fg text-paper" : "bg-well text-fg hover:bg-line"}`}
    >
      {children}
    </button>
  );
}

export function Line({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b border-line/60 py-2">
      <span className="text-mute">{k}</span>
      <span className="text-right font-medium tabular-nums">{v}</span>
    </div>
  );
}

/** Label over a block of the form, with an optional note on the right. */
export function Question({ label, note, children }: { label: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className="text-base font-semibold text-fg">{label}</span>
        {note && <span className="text-xs text-mute">{note}</span>}
      </div>
      {children}
    </div>
  );
}

/** One of the numbered parts of the plan form: buy, protect, rotate. */
export function Step({ n, title, optional = false, children }: { n: number; title: string; optional?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className={n > 1 ? "border-t border-line pt-6" : ""}>
      <h2 className="mb-5 flex items-baseline gap-2.5">
        <span className="display text-2xl text-accent">{n}</span>
        <span className="display text-2xl text-fg">{title}</span>
        {optional && <span className="text-sm text-mute">optional</span>}
      </h2>
      <div className="space-y-7">{children}</div>
    </section>
  );
}

/** One row of the dark result box: what may happen, and what it means in dollars. */
export function Outcome({ when, what, note, bad = false }: { when: string; what: ReactNode; note: string; bad?: boolean }) {
  return (
    <li className="flex items-center justify-between gap-4 py-4">
      <span className="text-lg">{when}</span>
      <span className="text-right">
        <span className={`block text-2xl font-semibold tabular-nums ${bad ? "text-paper" : "text-guard"}`}>{what}</span>
        <span className="block text-sm text-slab-mute">{note}</span>
      </span>
    </li>
  );
}
