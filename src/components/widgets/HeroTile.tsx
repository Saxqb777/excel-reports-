"use client";
import { useMemo } from "react";
import type { HeroWidget } from "@/lib/dashboard/types";
import { computeMetric, timeSeries } from "@/lib/engine/metrics";
import { formatDate, formatNumber } from "@/lib/engine/format";
import { useDashboard } from "@/lib/ui/dashboard-state";
import { useTween } from "@/lib/ui/tween";

/**
 * The headline card: a solid (inverted) card with one big figure, an optional second figure beside it, a progress bar
 * and up to three small figure tiles underneath. A tile with a filter applies it to the whole dashboard on click; the
 * active tile is drawn solid. Every figure follows the dashboard's filters except this card's own selection.
 */
export function HeroTile({ w }: { w: HeroWidget }) {
  const { snapshot, maskFor, dispatch, isSelected } = useDashboard();
  const mask = maskFor(w.id);
  const value = useMemo(() => computeMetric(snapshot, mask, w.metric), [snapshot, mask, w.metric]);
  const aside = useMemo(() => (w.aside ? computeMetric(snapshot, mask, w.aside.metric) : null), [snapshot, mask, w.aside]);
  const progress = useMemo(() => (w.progress ? computeMetric(snapshot, mask, w.progress.metric) : null), [snapshot, mask, w.progress]);
  const tiles = useMemo(() => w.tiles.map((t) => computeMetric(snapshot, mask, t.metric)), [snapshot, mask, w.tiles]);
  const trend = useMemo(() => (w.trend ? timeSeries(snapshot, mask, w.trend.dateField, w.trend.unit, w.metric).slice(-12) : []), [snapshot, mask, w.trend, w.metric]);
  const tw = useTween(value);
  const sel = isSelected(w.id);
  const fmt = w.metric.format ?? "integer";
  const toggle = (i: number) => {
    const t = w.tiles[i];
    if (!t.onClick) return;
    dispatch({ type: "toggle", selection: { widgetId: w.id, field: "__hero__", values: [String(i)], label: t.label, extra: t.onClick } });
  };
  const share = progress === null ? null : Math.max(0, Math.min(1, progress));
  return (
    <section className="tile hero-card h-full w-full" aria-label={w.title}>
      <div className="flex h-full flex-col px-5 pt-4 pb-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="hero-title text-[16px] font-semibold leading-tight">{w.title}</h3>
          {sel && <button type="button" className="hero-clear rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold" onClick={() => dispatch({ type: "clearSelection", widgetId: w.id })} title="Clear this filter">{sel.label} ×</button>}
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-2">
          <div className="flex items-end gap-2.5">
            <span className="num hero-value whitespace-nowrap text-[46px] font-bold leading-[0.9] tracking-[-0.03em]">{formatNumber(tw === null ? null : fmt === "percent" ? tw : Math.round(tw), fmt, w.metric.currency, true, w.metric.decimals)}</span>
            {w.caption && <span className="hero-sub max-w-[9rem] pb-0.5 text-[13px] leading-tight">{w.caption}</span>}
          </div>
          {w.aside && (
            <div className="hero-aside flex items-end gap-2 pl-4">
              <span className="num text-[30px] font-bold leading-[0.9] tracking-[-0.02em]">{formatNumber(aside, w.aside.metric.format ?? "integer", w.aside.metric.currency, true, w.aside.metric.decimals)}</span>
              <span className="hero-sub max-w-[8rem] pb-0.5 text-[13px] leading-tight">{w.aside.label}</span>
            </div>
          )}
        </div>
        {w.progress && (
          <div className="mt-4 flex items-center gap-3">
            <div className="hero-track h-2 flex-1 overflow-hidden rounded-full" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share === null ? undefined : Math.round(share * 100)} aria-label={w.progress.label}>
              <div className="hero-fill h-full rounded-full" style={{ width: `${(share ?? 0) * 100}%`, transition: "width 500ms ease" }} />
            </div>
            <span className="num hero-sub whitespace-nowrap text-[13px]">{share === null ? "–" : `${Math.round(share * 100)}%`} {w.progress.label}</span>
          </div>
        )}
        {trend.length >= 2 && <Trend points={trend.map((p) => p.value ?? 0)} labels={trend.map((p) => formatDate(p.t, w.trend?.unit === "month" ? "month" : "short"))} />}
        <div className="mt-auto grid gap-2.5 pt-4" style={{ gridTemplateColumns: `repeat(${Math.max(1, w.tiles.length)}, minmax(0, 1fr))` }}>
          {w.tiles.map((t, i) => {
            const on = sel?.values[0] === String(i);
            return (
              <button key={t.label} type="button" onClick={() => toggle(i)} disabled={!t.onClick} aria-pressed={t.onClick ? on : undefined}
                className={`hero-mini flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-[18px] px-1.5 py-3 text-center ${on ? "hero-mini-on" : ""} ${t.onClick ? "cursor-pointer" : "cursor-default"}`}>
                <span className={`num hero-mini-value whitespace-nowrap font-bold leading-tight ${w.tiles.length > 3 ? "text-[16.5px]" : "text-[22px]"}`}>{formatNumber(tiles[i], t.metric.format ?? "integer", t.metric.currency, true, t.metric.decimals)}</span>
                <span className="w-full truncate text-[12.5px] font-semibold leading-tight">{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** The headline figure month by month, as a soft area across the card, with the first and last period named. */
function Trend({ points, labels }: { points: number[]; labels: string[] }) {
  const max = Math.max(...points, 1e-9);
  const W = 100, H = 40;
  const xy = points.map((v, i) => [(i / (points.length - 1)) * W, H - (v / max) * (H - 4) - 2] as const);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  return (
    <div className="mt-3 flex min-h-[48px] flex-1 flex-col">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="hero-trend min-h-0 w-full flex-1" aria-hidden>
        <path d={`${line} L${W},${H} L0,${H} Z`} className="hero-trend-area" />
        <path d={line} className="hero-trend-line" vectorEffect="non-scaling-stroke" fill="none" />
      </svg>
      <div className="hero-sub mt-1 flex justify-between text-[11.5px]"><span>{labels[0]}</span><span>{labels[labels.length - 1]}</span></div>
    </div>
  );
}
