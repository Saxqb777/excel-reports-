"use client";
import { useMemo } from "react";
import type { FilterExpr, Snapshot } from "@/lib/schema/types";
import type { CardsWidget } from "@/lib/dashboard/types";
import { computeMetric } from "@/lib/engine/metrics";
import { rowMatches } from "@/lib/engine/filters";
import { formatNumber } from "@/lib/engine/format";
import { useDashboard } from "@/lib/ui/dashboard-state";
import { catVar } from "@/lib/ui/colors";
import { Ring } from "./Ring";

function noteOf(snapshot: Snapshot, mask: Uint8Array, note: { field: string; filter: FilterExpr }): string | null {
  for (let i = 0; i < snapshot.n; i++) if (mask[i] && rowMatches(snapshot.columns, i, note.filter)) { const v = snapshot.columns[note.field]?.[i]; if (v != null) return String(v); }
  return null;
}

/**
 * A row of solid cards (one per item: a stream, a team…): name, figure, a ring for a 0–1 ratio and a caption. Clicking a
 * card filters the dashboard to it; clicking it again clears the filter. The cards sit on the page without a frame.
 */
export function CardsTile({ w }: { w: CardsWidget }) {
  const { snapshot, maskFor, dispatch, isSelected } = useDashboard();
  const mask = maskFor(w.id);
  const values = useMemo(() => w.items.map((it) => ({
    value: computeMetric(snapshot, mask, it.metric),
    ring: it.ring ? computeMetric(snapshot, mask, it.ring) : null,
    note: it.note ? noteOf(snapshot, mask, it.note) : null,
    caption: it.caption ? computeMetric(snapshot, mask, it.caption.metric) : null,
  })), [snapshot, mask, w.items]);
  const sel = isSelected(w.id);
  const toggle = (i: number) => {
    const it = w.items[i];
    if (!it.onClick) return;
    dispatch({ type: "toggle", selection: { widgetId: w.id, field: "__cards__", values: [String(i)], label: it.label, extra: it.onClick } });
  };
  return (
    <section className="cards-row h-full w-full" aria-label={w.title}>
      <div className="grid h-full gap-4" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${w.minWidth ?? 240}px), 1fr))`, gridAutoRows: "minmax(0, 150px)", alignContent: "start" }}>
        {w.items.map((it, i) => {
          const v = values[i];
          if (w.hideEmpty && !v.value) return null;
          const on = sel?.values[0] === String(i);
          const dim = Boolean(sel) && !on;
          return (
            <button key={it.label} type="button" onClick={() => toggle(i)} disabled={!it.onClick} aria-pressed={it.onClick ? on : undefined}
              className={`solid-card ${it.muted ? "solid-card-muted" : ""} flex min-h-0 min-w-0 flex-col justify-between rounded-[22px] px-5 py-4 text-left ${on ? "solid-card-on" : ""} ${it.onClick ? "cursor-pointer" : "cursor-default"}`} style={{ opacity: dim ? 0.55 : 1, ["--tone" as string]: it.color ?? catVar(i) }}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-[15.5px] font-semibold leading-tight">{it.label}</div>
                  <div className="num mt-1.5 whitespace-nowrap text-[26px] font-bold leading-none tracking-[-0.02em]">{formatNumber(v.value, it.metric.format ?? "integer", it.metric.currency, true, it.metric.decimals)}</div>
                </div>
                {it.muted && <span className="shrink-0 whitespace-nowrap rounded-full border border-dashed px-2 py-0.5 text-[11.5px] font-semibold" style={{ borderColor: "var(--tone)", color: "var(--ink-2)" }}>{it.muted}</span>}
                {it.ring && (
                  <span className="flex shrink-0 flex-col items-center gap-1">
                    <Ring value={v.ring} size={46} stroke={3.5}>
                      <span className="num text-[11.5px] font-bold">{v.ring === null ? "–" : `${Math.round(v.ring * 100)}%`}</span>
                    </Ring>
                    {it.ringLabel && <span className="solid-sub text-[11px] leading-none">{it.ringLabel}</span>}
                  </span>
                )}
              </div>
              <div className={`mt-2 flex gap-2 text-[12.5px] ${it.note ? "items-start leading-snug" : "items-center"}`}>
                <span className={`solid-dot h-1.5 w-1.5 shrink-0 rounded-full ${it.note ? "mt-1.5" : ""}`} />
                <span className={`solid-sub ${it.note ? "line-clamp-2" : "truncate"}`} title={v.note ?? undefined}>
                  {it.caption ? <><span className="num font-semibold">{formatNumber(v.caption, it.caption.metric.format ?? "integer", it.caption.metric.currency, true, it.caption.metric.decimals)}</span> {it.caption.label}</> : v.note}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
