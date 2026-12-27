"use client";
import { useMemo } from "react";
import type { KpiWidget } from "@/lib/dashboard/types";
import { computeMetric, timeSeries } from "@/lib/engine/metrics";
import { formatDelta, formatNumber } from "@/lib/engine/format";
import { deltaTone } from "@/lib/ui/colors";
import { useDashboard } from "@/lib/ui/dashboard-state";
import { useTween } from "@/lib/ui/tween";
import { Sparkline } from "@/components/charts/Sparkline";
import { useTooltip } from "@/lib/ui/tooltip";
import type { Anomaly } from "@/lib/intelligence/anomalies";

export function KpiTile({ w, anomaly, previous, comparedTo }: { w: KpiWidget; anomaly?: Anomaly; previous?: number | null; comparedTo?: number | null }) {
  const { snapshot, maskFor, dispatch, isSelected, baseMask, state } = useDashboard();
  const tip = useTooltip();
  const mask = maskFor(w.id);
  const value = useMemo(() => computeMetric(snapshot, mask, w.metric), [snapshot, mask, w.metric]);
  const all = useMemo(() => computeMetric(snapshot, baseMask, w.metric), [snapshot, baseMask, w.metric]);
  const secondary = useMemo(() => (w.secondary ? computeMetric(snapshot, mask, w.secondary.metric) : null), [snapshot, mask, w.secondary]);
  const spark = useMemo(() => (w.sparkline ? timeSeries(snapshot, mask, w.sparkline.dateField, w.sparkline.unit, w.metric).slice(-12) : null), [snapshot, mask, w.sparkline, w.metric]);
  const tw = useTween(value);
  const fmt = w.metric.format ?? "integer";
  const sel = isSelected(w.id);
  const filteredElsewhere = mask !== baseMask && value !== all;
  // The previous version's figure is for every row: with a unit, a month or a search picked, the two are not comparable, so no change is shown.
  const narrowed = Object.keys(state.controls).length > 0 || state.dateRange.from !== null || state.dateRange.to !== null || state.search.trim() !== "";
  const delta = previous !== null && previous !== undefined && all !== null && !filteredElsewhere && !narrowed ? all - previous : null;
  const dTone = deltaTone(delta, w.good ?? "up");
  const click = () => {
    if (!w.onClick) return;
    dispatch({ type: "toggle", selection: { widgetId: w.id, field: "__kpi__", values: [], label: w.title, extra: w.onClick } });
  };
  return (
    <section className={`tile h-full w-full ${w.onClick ? "cursor-pointer" : ""} ${sel ? "bg-[var(--accent-wash)]" : ""}`} onClick={click} aria-label={w.title}
      onPointerEnter={(e) => filteredElsewhere && tip.show(e, { title: w.title, rows: [{ label: "In current selection", value: formatNumber(value, fmt, w.metric.currency) }, { label: "All filtered rows", value: formatNumber(all, fmt, w.metric.currency), muted: true }] })}
      onPointerMove={tip.move} onPointerLeave={tip.hide}>
      <div className="flex h-full flex-col justify-between px-3.5 pt-2.5 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="label-strong">{w.title}</div>
          <div className="flex items-center gap-1.5">
            {anomaly && <span className={`chip h-[18px] px-1.5 text-[14px] ${anomaly.tone === "neg" ? "border-neg text-neg" : "border-warn text-warn"}`} title={anomaly.detail}>unusual</span>}
            {sel && <span className="chip chip-on h-[18px] px-1.5 text-[14px]">filtering</span>}
          </div>
        </div>
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="kpi-value" aria-live="polite">{formatNumber(tw === null ? null : fmt === "percent" ? tw : Math.round(tw * 10) / 10, fmt, w.metric.currency, true, w.metric.decimals)}</div>
            <div className="kpi-sub num mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0 text-[14px] text-ink-3">
              {delta !== null && (
                <span className={`inline-flex items-center gap-1 whitespace-nowrap ${dTone === "pos" ? "text-pos" : dTone === "neg" ? "text-neg" : "text-ink-3"}`} title={`Compared with version ${comparedTo ?? "previous"}`}>
                  <span aria-hidden>{delta > 0 ? "▲" : delta < 0 ? "▼" : "▬"}</span>{formatDelta(delta, fmt)}<span className="text-ink-4">vs v{comparedTo}</span>
                </span>
              )}
              {w.secondary && <span className="whitespace-nowrap"><span className="text-ink-2">{formatNumber(secondary, w.secondary.metric.format ?? "integer", w.secondary.metric.currency, secondary !== null && Math.abs(secondary) >= 1e6, w.secondary.metric.decimals)}</span> {w.secondary.label}</span>}
              {filteredElsewhere && <span>{fmt === "percent" || fmt === "days" ? "overall" : "of"} {formatNumber(all, fmt, w.metric.currency, true)}</span>}
            </div>
          </div>
          {spark && spark.length >= 2 && <div className="shrink-0 pb-0.5"><Sparkline values={spark.map((p) => p.value)} /></div>}
        </div>
      </div>
    </section>
  );
}
