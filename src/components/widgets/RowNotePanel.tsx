import type { RowNote } from "@/lib/dashboard/types";

/** The story behind one table row: its figures, the route or steps it went through, and the explanation in words. */
export function RowNotePanel({ note, facts }: { note: RowNote; facts: { label: string; value: string; tone?: "neg" }[] }) {
  return (
    <div className="rounded-xl border border-line bg-bg-elev px-4 py-3.5 text-left" style={{ borderLeft: "3px solid var(--neg)" }} role="note" aria-label={note.title}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
        <h4 className="text-[15.5px] font-semibold text-ink">{note.title}</h4>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          {facts.map((f) => <span key={f.label} className="whitespace-nowrap text-[14px] text-ink-3">{f.label} <span className={`num font-semibold ${f.tone === "neg" ? "text-neg" : "text-ink"}`}>{f.value}</span></span>)}
        </div>
      </div>
      {note.steps && (
        <ol className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-2">
          {note.steps.map((s, n) => (
            <li key={n} className="flex items-center gap-1.5">
              {n > 0 && <span aria-hidden className="text-ink-4">→</span>}
              <span className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[13.5px] ${s.bad ? "border-neg font-semibold text-neg" : "border-line text-ink-2"}`}>{s.label}</span>
            </li>
          ))}
        </ol>
      )}
      {note.body.map((p, n) => <p key={n} className="mt-2.5 max-w-[120ch] whitespace-normal text-[14.5px] leading-relaxed text-ink-2">{p}</p>)}
    </div>
  );
}
