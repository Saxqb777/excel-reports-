"use client";
import type { Widget } from "@/lib/dashboard/types";
import { KpiTile } from "./KpiTile";
import { BarTile } from "./BarTile";
import { TimeTile } from "./TimeTile";
import { FunnelTile } from "./FunnelTile";
import { DotsTile } from "./DotsTile";
import { HeatmapTile } from "./HeatmapTile";
import { TableTile } from "./TableTile";
import { AuxTableTile } from "./AuxTableTile";
import { InsightsTile, type Insight } from "./InsightsTile";
import type { Anomaly } from "@/lib/intelligence/anomalies";
import { QualityTile } from "./QualityTile";
import { StoryTile } from "./StoryTile";
import { MonthsTile } from "./MonthsTile";
import { MapTile } from "./MapTile";
import { FlowTile } from "./FlowTile";
import { SpotlightTile } from "./SpotlightTile";
import { WaterfallTile } from "./WaterfallTile";
import { TreemapTile } from "./TreemapTile";
import { TicketsTile } from "./TicketsTile";
import { Tile } from "./Tile";
import { HeroTile } from "./HeroTile";
import { SumTile } from "./SumTile";
import { RingsTile } from "./RingsTile";
import { CardsTile } from "./CardsTile";

export interface IntelligenceProps { insights?: Insight[]; anomalies?: Anomaly[]; comparedTo?: number | null; previousKpis?: Record<string, number | null> | null; newIds?: string[]; changedIds?: string[] }

export function WidgetRenderer({ w, insights, anomalies, comparedTo, previousKpis, newIds, changedIds }: { w: Widget } & IntelligenceProps) {
  switch (w.type) {
    case "kpi": return <KpiTile w={w} anomaly={anomalies?.find((a) => a.scope === "metric" && a.widgetId === w.id)} previous={previousKpis?.[w.id]} comparedTo={comparedTo} />;
    case "bar": return <BarTile w={w} />;
    case "line": return <TimeTile w={w} />;
    case "funnel": return <FunnelTile w={w} />;
    case "dots": return <DotsTile w={w} />;
    case "heatmap": return <HeatmapTile w={w} />;
    case "table": return <TableTile w={w} newIds={newIds} changedIds={changedIds} comparedTo={comparedTo} />;
    case "auxTable": return <AuxTableTile w={w} />;
    case "insights": return <InsightsTile w={w} insights={insights} comparedTo={comparedTo} />;
    case "quality": return <QualityTile w={w} anomalies={anomalies} />;
    case "text": return <Tile title={w.title}><div className="text-[14px] text-ink-2 whitespace-pre-wrap">{w.body}</div></Tile>;
    case "story": return <StoryTile w={w} />;
    case "months": return <MonthsTile w={w} />;
    case "map": return <MapTile w={w} />;
    case "flow": return <FlowTile w={w} />;
    case "spotlight": return <SpotlightTile w={w} />;
    case "waterfall": return <WaterfallTile w={w} />;
    case "treemap": return <TreemapTile w={w} />;
    case "tickets": return <TicketsTile w={w} />;
    case "hero": return <HeroTile w={w} />;
    case "sum": return <SumTile w={w} />;
    case "rings": return <RingsTile w={w} />;
    case "cards": return <CardsTile w={w} />;
  }
}
