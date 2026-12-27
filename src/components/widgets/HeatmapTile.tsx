"use client";
import { useMemo, useState } from "react";
import type { HeatmapWidget } from "@/lib/dashboard/types";
import { computeMetric } from "@/lib/engine/metrics";
import { rowMatches } from "@/lib/engine/filters";
import { parseMonthLabel } from "@/lib/schema/normalize";
import { useDashboard } from "@/lib/ui/dashboard-state";
import { Heatmap, cellKey } from "@/components/charts/Heatmap";
import { Tile, DataTable } from "./Tile";
import { formatNumber } from "@/lib/engine/format";
import { Empty } from "./BarTile";

export function HeatmapTile({ w }: { w: HeatmapWidget }) {
  const { snapshot, maskFor, dispatch, isSelected, fields } = useDashboard();
  const mask = maskFor(w.id);
  const rf = fields.get(w.rowDim), cf = fields.get(w.colDim);
  const data = useMemo(() => {
    const rc = snapshot.columns[w.rowDim] ?? [], cc = snapshot.columns[w.colDim] ?? [];
    const rows = new Set<string>(), cols = new Set<string>();
    const idx = new Map<string, number[]>();
    const size = new Map<string, number>();
    for (let i = 0; i < snapshot.n; i++) {
      if (!mask[i] || rc[i] === null || cc[i] === null) continue;
      if (w.filter && !rowMatches(snapshot.columns, i, w.filter)) continue;
      size.set(String(rc[i]), (size.get(String(rc[i])) ?? 0) + 1);
      const r = String(rc[i]), c = String(cc[i]);
      rows.add(r); cols.add(c);
      const k = cellKey(r, c);
      if (!idx.has(k)) idx.set(k, []);
      idx.get(k)!.push(i);
    }
    const cells: Record<string, number> = {};
    for (const [k, is] of idx) {
      const sub = new Uint8Array(snapshot.n);
      for (const i of is) sub[i] = 1;
      cells[k] = computeMetric(snapshot, sub, w.metric) ?? 0;
    }
    const orderBy = (set: Set<string>, order?: string[]) => { const o = [...(order ?? [])]; for (const x of set) if (!o.includes(x)) o.push(x); return o; };
    // Quarters ("Q1 2026") read left to right in calendar order.
    const colList = orderBy(cols, cf?.order);
    // An average (or a ratio) over a row is worked out over the row's own lines, and rows with nothing to show are left out.
    const additive = w.metric.agg === "sum" || w.metric.agg === "count";
    const rowList = orderBy(rows, rf?.order).filter((r) => additive || rows.has(r));
    // Without a fixed order, the rows with the most lines come first (the busiest countries).
    if (!additive && !rf?.order) rowList.sort((a, b) => (size.get(b) ?? 0) - (size.get(a) ?? 0) || a.localeCompare(b));
    const totals: Record<string, number | null> | undefined = additive ? undefined : Object.fromEntries(rowList.map((r) => {
      const sub = new Uint8Array(snapshot.n);
      for (const c of cols) for (const i of idx.get(cellKey(r, c)) ?? []) sub[i] = 1;
      return [r, computeMetric(snapshot, sub, w.metric)];
    }));
    return { rows: rowList, cols: cf?.derived?.kind === "quarterLabel" ? colList.sort((a, b) => (parseMonthLabel(a) ?? 0) - (parseMonthLabel(b) ?? 0)) : colList, cells, totals };
  }, [snapshot, mask, w, rf, cf]);
  const sel = isSelected(w.id);
  const [table, setTable] = useState(false);
  return (
    <Tile title={w.title} subtitle={w.subtitle} selected={Boolean(sel)} onClear={() => dispatch({ type: "clearSelection", widgetId: w.id })} tableActive={table} onToggleTable={() => setTable((t) => !t)}>
      {data.rows.length === 0 ? <Empty /> : table ? <DataTable columns={[rf?.label ?? w.rowDim, ...data.cols]} rows={data.rows.map((r) => [r, ...data.cols.map((c) => formatNumber(data.cells[cellKey(r, c)] ?? 0, w.metric.format ?? "integer", w.metric.currency))])} /> : <Heatmap rows={data.rows} cols={data.cols} cells={data.cells} totals={data.totals} totalLabel={data.totals ? "Overall" : undefined} format={w.metric.format ?? "integer"} currency={w.metric.currency}
        onSelect={(r, c) => dispatch({ type: "toggle", selection: { widgetId: w.id, field: w.rowDim, values: [r], label: `${rf?.label ?? w.rowDim} = ${r} · ${cf?.label ?? w.colDim} = ${c}`, extra: { field: w.colDim, op: "eq", value: c } } })} />}
    </Tile>
  );
}
