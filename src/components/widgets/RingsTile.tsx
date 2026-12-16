"use client";
import { useMemo } from "react";
import type { RingsWidget } from "@/lib/dashboard/types";
import { computeMetric, groupBy } from "@/lib/engine/metrics";
import { rowMatches } from "@/lib/engine/filters";
import { formatNumber } from "@/lib/engine/format";
import { catVar } from "@/lib/ui/colors";
import { useDashboard } from "@/lib/ui/dashboard-state";
import { useTooltip } from "@/lib/ui/tooltip";
import { Tile } from "./Tile";

/**
 * Concentric rings, one per value of the dimension (largest outside), each closed to its share of the total. The
 * legend beside it names every ring with its figure and share; clicking a ring or its legend line filters the dashboard.
 * Values past `topN` are folded into "Other" so the rings stay readable.
 */
export function RingsTile({ w }: { w: RingsWidget }) {
  const { snapshot, maskFor, dispatch, isSelected, fields } = useDashboard();
  const tip = useTooltip();
  const base = maskFor(w.id);
  const mask = useMemo(() => {
    if (!w.filter) return base;
    const out = new Uint8Array(base.length);
    for (let i = 0; i < base.length; i++) out[i] = base[i] && rowMatches(snapshot.columns, i, w.filter) ? 1 : 0;
    return out;
  }, [base, w.filter, snapshot.columns]);
  const fmt = w.metric.format ?? "integer";
  const rows = useMemo(() => {
    const all = groupBy(snapshot, mask, w.dimension, w.metric, { sort: "value", includeNull: Boolean(w.nullLabel), nullLabel: w.nullLabel }).filter((r) => (r.value ?? 0) > 0);
    const top = w.topN ?? 4;
    if (all.length <= top) return all.map((r) => ({ key: r.key, value: r.value, other: false }));
    const rest = all.slice(top - 1).reduce((a, r) => a + (r.value ?? 0), 0);
    return [...all.slice(0, top - 1).map((r) => ({ key: r.key, value: r.value, other: false })), { key: "Other", value: rest, other: true }];
  }, [snapshot, mask, w.dimension, w.metric, w.topN, w.nullLabel]);
  const total = rows.reduce((a, r) => a + (r.value ?? 0), 0);
  const headline = useMemo(() => (w.headline ? computeMetric(snapshot, mask, w.headline.metric) : null), [snapshot, mask, w.headline]);
  const sel = isSelected(w.id);
  const pick = (key: string, other: boolean) => {
    if (other) return;
    dispatch({ type: "toggle", selection: { widgetId: w.id, field: w.dimension, values: [key], label: `${fields.get(w.dimension)?.label ?? w.dimension} = ${key}` } });
  };
  const size = 150, stroke = 10, gap = 5;
  return (
    <Tile title={w.title} subtitle={w.subtitle} selected={Boolean(sel)} onClear={() => dispatch({ type: "clearSelection", widgetId: w.id })}>
      <div className="flex h-full min-h-0 flex-col gap-2">
        {w.headline && (
          <div className="flex items-baseline gap-2">
            <span className="num text-[24px] font-bold leading-none text-ink">{formatNumber(headline, w.headline.metric.format ?? "integer", w.headline.metric.currency, true, w.headline.metric.decimals)}</span>
            <span className="text-[13.5px] text-ink-3">{w.headline.label}</span>
          </div>
        )}
        {rows.length === 0 ? <div className="text-[14px] text-ink-3">Nothing in the current selection.</div> : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
            <ul className="order-2 w-full space-y-0.5">
              {rows.map((r, i) => {
                const on = sel?.values[0] === r.key;
                const dim = Boolean(sel) && !on;
                return (
                  <li key={r.key}>
                    <button type="button" onClick={() => pick(r.key, r.other)} disabled={r.other} className="flex w-full min-w-0 items-center gap-2 rounded-[10px] px-1.5 py-1 text-left hover:bg-bg-hover disabled:hover:bg-transparent" style={{ opacity: dim ? 0.45 : 1 }}>
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.other ? "var(--neutral-mark)" : w.colors?.[r.key] ?? catVar(i) }} />
                      <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-ink-2">{r.key}</span>
                      <span className="num shrink-0 text-[13px] text-ink-3">{total ? Math.round(((r.value ?? 0) / total) * 100) : 0}%</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="order-1 shrink-0" role="img" aria-label={`${w.title}: ${rows.map((r) => `${r.key} ${formatNumber(r.value, fmt, w.metric.currency, true)}`).join(", ")}`}>
              <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
                {rows.map((r, i) => {
                  const rad = size / 2 - stroke / 2 - i * (stroke + gap);
                  if (rad <= stroke) return null;
                  const c = 2 * Math.PI * rad;
                  const share = total ? (r.value ?? 0) / total : 0;
                  const on = sel?.values[0] === r.key;
                  const dim = Boolean(sel) && !on;
                  const colour = r.other ? "var(--neutral-mark)" : w.colors?.[r.key] ?? catVar(i);
                  return (
                    <g key={r.key} className={r.other ? "" : "cursor-pointer"} onClick={() => pick(r.key, r.other)} style={{ opacity: dim ? 0.35 : 1 }}
                      onPointerEnter={(e) => tip.show(e, { title: r.key, rows: [{ label: "Value", value: formatNumber(r.value, fmt, w.metric.currency) }, { label: "Share", value: `${Math.round(share * 1000) / 10}%`, muted: true }] })} onPointerMove={tip.move} onPointerLeave={tip.hide}>
                      <circle cx={size / 2} cy={size / 2} r={rad} fill="none" stroke="var(--line)" strokeWidth={stroke} />
                      <circle cx={size / 2} cy={size / 2} r={rad} fill="none" stroke={colour} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.01, share))} style={{ transition: "stroke-dashoffset 500ms ease" }} />
                    </g>
                  );
                })}
              </g>
              <text x={size / 2} y={size / 2 + 5} textAnchor="middle" className="num fill-[var(--ink)]" fontSize={15} fontWeight={700}>{formatNumber(total, fmt, w.metric.currency, true)}</text>
            </svg>
          </div>
        )}
      </div>
    </Tile>
  );
}
