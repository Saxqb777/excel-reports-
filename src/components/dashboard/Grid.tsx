"use client";
import { useEffect, useState } from "react";
import GridLayout, { useContainerWidth, verticalCompactor, type Layout as RglLayout, type LayoutItem } from "react-grid-layout";
import type { Page, Widget } from "@/lib/dashboard/types";
import { WidgetRenderer, type IntelligenceProps } from "@/components/widgets/WidgetRenderer";
import { useDashboard } from "@/lib/ui/dashboard-state";
import { TileActionsProvider } from "@/components/widgets/Tile";

export const ROW_HEIGHT = 36;
/** Grid rows an open table note takes; exports make room for it instead of clipping the table. */
const NOTE_ROWS = 9;
const PHONE_MAX = 720;

/** Exports draw table notes open: those tables grow and everything below moves down. */
function withOpenNotes(page: Page, items: Page["grid"]): Page["grid"] {
  let out = items;
  for (const g of items) {
    const w = page.widgets.find((x) => x.id === g.i);
    const extra = w?.type === "table" ? (w.notes?.length ?? 0) * NOTE_ROWS : 0;
    if (!extra) continue;
    const cur = out.find((x) => x.i === g.i)!;
    out = out.map((x) => (x.i === g.i ? { ...x, h: x.h + extra } : x.y >= cur.y + cur.h ? { ...x, y: x.y + extra } : x));
  }
  return out;
}

/** Below phone width, tiles stack in reading order: KPIs two per row, everything else full width. */
function phoneLayout(page: Page, hidden: Set<string>): RglLayout {
  const items = page.grid.filter((g) => !hidden.has(g.i)).slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const out: LayoutItem[] = [];
  let y = 0, kpiCol = 0;
  const typeOf = (g: { i: string } | undefined) => (g ? page.widgets.find((x) => x.id === g.i)?.type : undefined);
  for (let n = 0; n < items.length; n++) {
    const g = items[n];
    const t = typeOf(g);
    if (t === "kpi") {
      const alone = kpiCol === 0 && typeOf(items[n + 1]) !== "kpi";
      out.push({ i: g.i, x: kpiCol, y, w: alone ? 2 : 1, h: 4, static: true });
      if (kpiCol === 1 || alone) { kpiCol = 0; y += 4; } else kpiCol = 1;
      continue;
    }
    if (kpiCol === 1) { kpiCol = 0; y += 4; }
    const h = t === "insights" ? 6 : t === "table" ? Math.max(11, g.h) : t === "quality" ? 22 : t === "story" ? 9 : t === "months" ? 4 : t === "map" || t === "flow" || t === "treemap" ? 9 : t === "tickets" ? 24 : t === "spotlight" ? 10 : t === "waterfall" ? 8 : t === "hero" ? ((page.widgets.find((x) => x.id === g.i) as { trend?: unknown } | undefined)?.trend ? 9 : 6) : t === "rings" ? 8 : t === "cards" ? Math.max(5, (page.widgets.find((x) => x.id === g.i) as { items?: unknown[] } | undefined)?.items?.length ?? 1) * 3 : Math.max(6, Math.min(g.h, 9));
    out.push({ i: g.i, x: 0, y, w: 2, h, static: true });
    y += h;
  }
  return out;
}

export function Grid({ page, editable = false, onLayoutChange, onHide, intelligence, compact = false, gutter = 1 }: { page: Page; editable?: boolean; onLayoutChange?: (l: RglLayout) => void; onHide?: (id: string) => void; intelligence?: IntelligenceProps; compact?: boolean; /** Space between tiles: 1px hairlines (terminal look) or a card gap. */ gutter?: number }) {
  const { width, containerRef, mounted } = useContainerWidth();
  const [expanded, setExpanded] = useState<Widget | null>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(null); }; if (expanded) window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [expanded]);
  const hidden = new Set(page.hidden ?? []);
  const { print } = useDashboard();
  const visible = page.grid.filter((g) => !hidden.has(g.i));
  const items = print ? withOpenNotes(page, visible) : visible;
  const phone = !compact && width > 0 && width < PHONE_MAX;
  const layout: RglLayout = phone ? phoneLayout(page, hidden) : items.map((g) => ({ ...g, static: !editable }));
  const canEdit = editable && !phone;
  return (
    <div ref={containerRef} className={`w-full ${gutter > 1 ? "bg-transparent" : "bg-line"}`}>
      {mounted && width > 0 && (
        <GridLayout
          key={page.id}
          width={width}
          layout={layout}
          gridConfig={{ cols: phone ? 2 : 12, rowHeight: ROW_HEIGHT, margin: [gutter, gutter], containerPadding: gutter > 1 ? [gutter + 4, gutter + 4] : [0, 0] }}
          dragConfig={{ enabled: canEdit, handle: ".drag-handle" }}
          resizeConfig={{ enabled: canEdit }}
          compactor={verticalCompactor}
          onLayoutChange={(l) => canEdit && onLayoutChange?.(l)}
        >
          {items.map((g, i) => {
            const w = page.widgets.find((x) => x.id === g.i);
            const expandable = Boolean(w && w.type !== "kpi" && w.type !== "insights" && !compact);
            return (
              <div key={g.i} className={`tile ${canEdit ? "outline outline-1 outline-dashed outline-[var(--line-strong)]" : ""}`}>
                <div className="h-full w-full" style={{ animation: compact ? undefined : `tile-in 320ms cubic-bezier(.2,.7,.2,1) both`, animationDelay: `${Math.min(i, 12) * 22}ms` }}>
                  {canEdit && <div className="drag-handle absolute inset-x-0 top-0 z-[2] h-8 cursor-grab active:cursor-grabbing" title="Drag to move" />}
                  <TileActionsProvider value={{ expand: expandable ? () => setExpanded(w!) : undefined, hide: canEdit && onHide ? () => onHide(g.i) : undefined, editing: canEdit }}>
                    {w ? <WidgetRenderer w={w} {...intelligence} /> : <div className="p-3 text-[14px] text-ink-3">Missing widget {g.i}</div>}
                  </TileActionsProvider>
                </div>
              </div>
            );
          })}
        </GridLayout>
      )}
      {expanded && (
        <div className="fixed inset-0 z-[70] bg-[color-mix(in_oklab,var(--bg-sunk)_78%,transparent)] p-2 sm:p-6 md:p-10" onClick={() => setExpanded(null)}>
          <div className="relative h-full w-full border border-line bg-bg shadow-[var(--shadow-pop)]" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={expanded.title}>
            <button type="button" className="chip absolute right-3 top-[5px] z-[2] h-[22px]" onClick={() => setExpanded(null)}>close ×</button>
            <TileActionsProvider value={{}}>
              <WidgetRenderer w={expanded} {...intelligence} />
            </TileActionsProvider>
          </div>
        </div>
      )}
    </div>
  );
}
