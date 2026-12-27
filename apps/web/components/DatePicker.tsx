"use client";
import { Chip, Question } from "./Choices";
import { Input } from "./ui";
import type { GuaranteeDate } from "@/lib/quotes";

const show = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** The day the guarantee counts: any day up to about three months ahead. */
export function DatePicker({ d, any, shown, note = "a nearer date costs less", shortest = false, label = "Until when?" }: { d: GuaranteeDate; any: boolean; shown: bigint | null; note?: string; shortest?: boolean; label?: string }) {
  if (!d.date && !d.min) return null;
  const presets = d.presets();
  const picked = d.expiry && new Date(d.expiry * 1000).toISOString().slice(0, 10);
  const moved = d.valid && picked !== d.date;
  return (
    <Question label={label} note={note}>
      <Input aria-label="Until when" type="date" value={d.date} min={d.min} max={d.max} onChange={(e) => d.setDate(e.target.value)} className="!text-lg font-semibold" />
      <div className="mt-2 flex flex-wrap gap-2">
        {shortest && <Chip onClick={() => d.setDate(presets[3])} active={d.date === presets[3]}>Shortest: {show(Date.parse(presets[3]) / 1000)}</Chip>}
        {["1 week", "1 month", "3 months"].map((name, i) => (
          <Chip key={name} onClick={() => d.setDate(presets[i])} active={d.date === presets[i]}>{name}</Chip>
        ))}
      </div>
      {!d.valid && <p className="mt-2 text-sm text-warn">Choose a day from tomorrow up to 86 days ahead.</p>}
      {any && moved && <p className="mt-2 text-sm text-mute">There are no market prices that day, so {show(d.expiry!)} is used.</p>}
      {!any && shown && d.valid && Number(shown) !== d.expiry && (
        <p className="mt-2 text-sm text-warn">Only fixed dates are on sale right now. The closest one is {show(Number(shown))}.</p>
      )}
    </Question>
  );
}
