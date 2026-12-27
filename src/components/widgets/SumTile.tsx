"use client";
import { useMemo } from "react";
import type { SumWidget } from "@/lib/dashboard/types";
import { computeMetric } from "@/lib/engine/metrics";
import { formatNumber } from "@/lib/engine/format";
import { useDashboard } from "@/lib/ui/dashboard-state";

/** "Cost before − paid now + savings with no before and after = total savings": the arithmetic behind the headline, in one line. */
export function SumTile({ w }: { w: SumWidget }) {
  const { snapshot, maskFor } = useDashboard();
  const mask = maskFor(w.id);
  const v = useMemo(() => {
    const terms = w.terms.map((t) => computeMetric(snapshot, mask, t.metric) ?? 0);
    const total = computeMetric(snapshot, mask, w.total.metric) ?? 0;
    const rest = total - terms.reduce((a, x, i) => a + (w.terms[i].sign === "-" ? -x : x), 0);
    return { terms, total, rest };
  }, [snapshot, mask, w]);
  const fmt = (x: number, m = w.total.metric) => formatNumber(x, m.format ?? "integer", m.currency, Math.abs(x) >= 1e6, m.decimals);
  // A remainder that rounds to nothing is not a term.
  const showRest = Boolean(w.rest) && Math.abs(v.rest) >= 0.5;
  const parts: { sign: string | null; label: string; value: string; note?: string; strong?: boolean }[] = [
    ...w.terms.map((t, i) => ({ sign: i === 0 ? null : t.sign === "-" ? "−" : "+", label: t.label, value: fmt(v.terms[i], t.metric), note: t.note })),
    ...(showRest ? [{ sign: v.rest < 0 ? "−" : "+", label: w.rest!.label, value: fmt(Math.abs(v.rest)), note: w.rest!.note }] : []),
    { sign: "=", label: w.total.label, value: fmt(v.total), strong: true },
  ];
  return (
    <section className="tile h-full w-full" aria-label={w.title}>
      <div className="flex h-full flex-col justify-center gap-2 px-5 py-3">
        <div className="flex items-baseline gap-2"><span className="label-strong">{w.title}</span>{w.subtitle && <span className="text-[13px] text-ink-3">{w.subtitle}</span>}</div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {parts.map((p) => (
            <div key={p.label} className="flex items-center gap-5">
              {p.sign && <span className="num text-[26px] font-semibold leading-none text-ink-3" aria-hidden>{p.sign}</span>}
              <div className="min-w-0" title={p.note}>
                <div className={`num whitespace-nowrap leading-none tracking-[-0.02em] ${p.strong ? "text-[30px] font-bold text-[var(--accent)]" : "text-[26px] font-bold"}`}>{p.value}</div>
                <div className="mt-1 text-[13px] leading-snug text-ink-3">{p.label}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
