"use client";
import { useMemo, useState } from "react";
import { useDashboard } from "@/lib/ui/dashboard-state";
import { distinctValues } from "@/lib/engine/metrics";
import { formatDate } from "@/lib/engine/format";
import { parseMonthLabel } from "@/lib/schema/normalize";
import { Select } from "@/components/ui/Select";

const DAY = 86_400_000;
const PRESETS: { id: string; label: string; days?: number }[] = [
  { id: "all", label: "All" }, { id: "30", label: "30d", days: 30 }, { id: "90", label: "90d", days: 90 }, { id: "365", label: "12m", days: 365 },
];

/** `inline`: rendered inside the v2 header (no border, no phone toggle), the controls wrap in place. */
/** `inline` sits the filters in a page header; `collapsible` keeps the phone toggle even then (the filters fold away under 768px). */
export function FilterRow({ inline = false, collapsible = false }: { inline?: boolean; collapsible?: boolean } = {}) {
  const fixed = inline && !collapsible;
  const { snapshot, layout, state, dispatch, fields, now } = useDashboard();
  const selects = layout.filters.filter((f) => f.kind === "select");
  const search = layout.filters.find((f) => f.kind === "search");
  const options = useMemo(() => Object.fromEntries(selects.map((s) => [s.field, distinctValues(snapshot, s.field)])), [snapshot, selects]);
  const dateField = layout.dateField && layout.datePresets !== false ? fields.get(layout.dateField) : undefined;
  const setPreset = (id: string, days?: number) => {
    if (!days) return dispatch({ type: "date", range: { from: null, to: null, preset: id } });
    const to = Math.floor(now / DAY) * DAY + DAY - 1;
    dispatch({ type: "date", range: { from: to - days * DAY, to, preset: id } });
  };
  const active = state.selections.length + Object.keys(state.controls).length + (state.search ? 1 : 0) + (state.dateRange.preset !== "all" ? 1 : 0);
  const [openMobile, setOpenMobile] = useState(false);
  return (
    <div className={inline ? "shrink-0" : "shrink-0 border-b border-line bg-bg"}>
    <div className={`flex items-center justify-between ${inline ? "py-1.5" : "px-3 py-1.5"} md:hidden ${fixed ? "!hidden" : ""}`}>
      <button type="button" className={`chip ${active ? "chip-on" : ""}`} onClick={() => setOpenMobile((o) => !o)} aria-expanded={openMobile}>Filters{active ? ` · ${active}` : ""} {openMobile ? "▴" : "▾"}</button>
      {active > 0 && <button type="button" className="btn h-[22px] px-2 py-0 text-[14px]" onClick={() => dispatch({ type: "reset" })}>Clear all</button>}
    </div>
    <div className={`${openMobile || fixed ? "flex" : "hidden"} min-h-9 flex-wrap items-center gap-x-4 gap-y-1.5 ${inline ? "px-0 py-0" : "px-3 py-1.5"} md:flex`}>
      {dateField && (
        <div className="flex items-center gap-1.5">
          <span className="label">{dateField.label}</span>
          <div className="flex">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" className={`chip -ml-px first:ml-0 ${state.dateRange.preset === p.id ? "chip-on" : ""}`} onClick={() => setPreset(p.id, p.days)}>{p.label}</button>
            ))}
          </div>
        </div>
      )}
      {selects.map((s) => {
        const f = fields.get(s.field);
        const opts = options[s.field] ?? [];
        // A month select reads in calendar order; other dimensions follow their configured order, else the most used first.
        const ordered = f?.order ? [...f.order.map((o) => opts.find((x) => x.value === o) ?? { value: o, count: 0 }), ...opts.filter((o) => !f.order!.includes(o.value))]
          : f?.semantic === "period" ? [...opts].sort((a, b) => (parseMonthLabel(a.value) ?? Infinity) - (parseMonthLabel(b.value) ?? Infinity)) : opts;
        const current = state.controls[s.field]?.[0] ?? "";
        return (
          <Select key={s.field} label={s.label ?? f?.label ?? s.field} value={current} options={ordered.map((o) => ({ value: o.value, label: o.value, count: o.count }))} onChange={(v) => dispatch({ type: "control", field: s.field, values: v ? [v] : [] })} />
        );
      })}
      {search && (
        <input className="field h-[22px] w-44 text-[14px]" placeholder={`Search ${search.label?.toLowerCase() === "search" ? "" : search.label ?? ""}`.trim() + "…"} value={state.search} onChange={(e) => dispatch({ type: "search", value: e.target.value })} aria-label="Search rows" />
      )}
      <div className="ml-auto flex items-center gap-2">
        {state.selections.map((s) => (
          <button key={s.widgetId} type="button" className="chip chip-on" onClick={() => dispatch({ type: "clearSelection", widgetId: s.widgetId })} title="Remove this selection">
            <span className="text-ink-3">{s.field === "__kpi__" || s.field === "__funnel__" ? "" : ""}</span>{s.label} <span className="text-ink-3">×</span>
          </button>
        ))}
        {state.dateRange.preset !== "all" && state.dateRange.from !== null && (
          <span className="num text-[14px] text-ink-3">{formatDate(state.dateRange.from)} – {formatDate(state.dateRange.to)}</span>
        )}
        {active > 0 && <button type="button" className="btn hidden h-[22px] px-2 py-0 text-[14px] md:inline-block" onClick={() => dispatch({ type: "reset" })}>Clear all</button>}
      </div>
    </div>
    </div>
  );
}
