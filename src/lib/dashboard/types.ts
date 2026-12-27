import type { FilterExpr } from "@/lib/schema/types";
import type { MetricSpec } from "@/lib/engine/metrics";

export type Unit = "week" | "month" | "day";

export interface WidgetBase {
  id: string;
  title: string;
  subtitle?: string;
  /** Free-text note shown in the widget's info reveal. */
  note?: string;
}

export interface KpiWidget extends WidgetBase {
  type: "kpi";
  metric: MetricSpec;
  /** Direction that is good news: drives delta colouring. */
  good?: "up" | "down" | "none";
  sparkline?: { dateField: string; unit: Unit };
  /** Clicking the tile applies this filter to the dashboard. */
  onClick?: FilterExpr;
  /** Small secondary line, e.g. "of 17 RFQs". */
  secondary?: { metric: MetricSpec; label: string };
}

export interface BarWidget extends WidgetBase {
  type: "bar";
  dimension: string;
  metric: MetricSpec;
  stackBy?: string;
  orientation?: "horizontal" | "vertical";
  topN?: number;
  /** "date" sorts month labels ("Jan 2026") chronologically. */
  sort?: "value" | "key" | "order" | "date";
  colorBy?: "single" | "status" | "categorical";
  includeNull?: boolean;
  /** false hides the share-of-total column (a measure that can be negative, such as a margin). */
  share?: boolean;
  /** Only rows matching this are grouped (a page about one stream of a merged table). */
  filter?: FilterExpr;
}

export interface LineWidget extends WidgetBase {
  type: "line";
  dateField: string;
  unit: Unit;
  series: { label: string; metric: MetricSpec; kind?: "line" | "bar" }[];
}

/** Shrinking bars, one per stage: rows matching `filter`, or `metric` summed (containers that reached each step of a plan). */
export interface FunnelWidget extends WidgetBase {
  type: "funnel";
  stages: { label: string; filter?: FilterExpr; metric?: MetricSpec; status?: "pos" | "neg" | "warn" | "neutral" | "accent" }[];
}

export interface DotsWidget extends WidgetBase {
  type: "dots";
  valueField: string;
  labelField?: string;
  colorField?: string;
  target?: number;
  targetLabel?: string;
  format?: MetricSpec["format"];
}

/** The explanation behind one table row, opened by clicking the row and always open in exports. */
export interface RowNote {
  /** The row whose `field` equals `value`. */
  field: string;
  value: string;
  title: string;
  /** Fields of that row shown as figures beside the title. */
  facts?: string[];
  steps?: { label: string; bad?: boolean }[];
  body: string[];
}

export interface TableWidget extends WidgetBase {
  type: "table";
  columns: string[];
  sort?: { field: string; dir: "asc" | "desc" };
  filter?: FilterExpr;
  pageSize?: number;
  search?: boolean;
  /** Field rendered as a status pill. */
  statusField?: string;
  /** Further fields rendered with a status dot (e.g. a document checklist). */
  statusFields?: string[];
  /** Show only the first rows in the widget's own sort order (a "top five" list); viewers can still re-sort those. */
  limit?: number;
  /** Roll rows sharing this field's value into one line (container lines → containers): measures sum, differing texts are listed. */
  groupBy?: string;
  /** Word for the row count in the footer, e.g. "containers". */
  rowLabel?: string;
  /** Shorter column headings for this table only, by field id. */
  labels?: Record<string, string>;
  /** Text columns that wrap instead of stretching the table (long company names). */
  wrap?: string[];
  /** Amounts without the currency in every cell (the subtitle says which currency). */
  bare?: boolean;
  /** Field whose value drives row emphasis (e.g. age). */
  emphasisField?: string;
  dense?: boolean;
  notes?: RowNote[];
  /** Widgets whose click filter also brings this table into view with its notes open. */
  openFrom?: string[];
}

export interface HeatmapWidget extends WidgetBase {
  type: "heatmap";
  rowDim: string;
  colDim: string;
  metric: MetricSpec;
  /** Only rows matching this make up the grid (a page about one unit or one mode). */
  filter?: FilterExpr;
}

/** A table over a secondary sheet (e.g. the vessel schedule), optionally with a column counting matching rows of the main table. */
export interface AuxTableWidget extends WidgetBase {
  type: "auxTable";
  sheet: string;
  columns?: string[];
  sort?: { field: string; dir: "asc" | "desc" };
  statusField?: string;
  pageSize?: number;
  rowLabel?: string;
  /** Count distinct `distinct` values of main-table rows whose `snapshotField` joins the sheet row's `keyColumn`; shown after `after`. */
  countColumn?: { label: string; keyColumn: string; snapshotField: string; distinct: string; after?: string };
}

export interface InsightsWidget extends WidgetBase { type: "insights" }
export interface QualityWidget extends WidgetBase { type: "quality" }
export interface TextWidget extends WidgetBase { type: "text"; body: string }

/** The period in one sentence: the latest (or selected) month's headline numbers, each with its trend and the change on the month before. */
export interface StoryWidget extends WidgetBase {
  type: "story";
  /** Date field that places a row in its month. */
  dateField: string;
  /** The month label field ("Oct 2026") the filter row selects on. */
  monthField: string;
  metrics: { id: string; label: string; metric: MetricSpec; good?: "up" | "down" | "none" }[];
}

/** One pill per month with a small stacked bar; clicking a month filters the whole dashboard to it. */
export interface MonthsWidget extends WidgetBase {
  type: "months";
  dateField: string;
  monthField: string;
  metric: MetricSpec;
  stackBy?: string;
}

/** A world map with one dot per country: size from `metric`, colour from the executed share when `executedMetric` is given. */
export interface MapWidget extends WidgetBase {
  type: "map";
  countryField: string;
  metric: MetricSpec;
  executedMetric?: MetricSpec;
  /** Words for the colour legend and table: what the metric and the executed metric count (defaults: requests, executed). */
  words?: { value: string; done: string };
  /** Label on the home marker (default "Al Foah"). */
  home?: string;
}

/** Ribbons from one dimension to the next (direction → mode → stage); hovering a node traces its flows, clicking filters. */
export interface FlowWidget extends WidgetBase {
  type: "flow";
  levels: string[];
  metric: MetricSpec;
}

/** A row of callout cards: for each dimension, the single biggest value of `metric` with its share of the total. */
export interface SpotlightWidget extends WidgetBase {
  type: "spotlight";
  metric: MetricSpec;
  items: { label: string; dimension: string }[];
  /** Only groups whose `countMetric` reaches this many compete (a per-container cost needs enough containers to mean anything). */
  minCount?: number;
  countMetric?: MetricSpec;
}

/** Floating bars from a base value through additions to a total (cost of goods + freight + customs … = landed cost). */
export interface WaterfallWidget extends WidgetBase {
  type: "waterfall";
  steps: { label: string; metric?: MetricSpec; kind?: "base" | "total" }[];
}

/** Nested boxes sized by `metric`: one box per `dimension` value, coloured by its `groupBy` value. Click filters. */
export interface TreemapWidget extends WidgetBase {
  type: "treemap";
  dimension: string;
  groupBy?: string;
  metric: MetricSpec;
}

/** One card per entity (a shipment): title, route timeline, tags, cost stack and totals. Click filters the dashboard to it. */
export interface TicketsWidget extends WidgetBase {
  type: "tickets";
  idField: string;
  titleField: string;
  subtitleField?: string;
  /** Fields that make the route, in order (origin port → via → destination → warehouse). Empty ones are skipped. */
  route: string[];
  dateField?: string;
  tags?: string[];
  countMetric?: MetricSpec;
  total: MetricSpec;
  stacks: { label: string; metric: MetricSpec }[];
  perMetric?: MetricSpec;
  goodsMetric?: MetricSpec;
  pageSize?: number;
}

/** The headline card: one big figure, a progress bar and up to three small figures underneath, each optionally a filter. */
export interface HeroWidget extends WidgetBase {
  type: "hero";
  metric: MetricSpec;
  caption?: string;
  /** Second figure beside the headline ("2 projects stopped"). */
  aside?: { metric: MetricSpec; label: string };
  /** A 0–1 ratio drawn as a bar under the headline. */
  progress?: { metric: MetricSpec; label: string };
  tiles: { label: string; metric: MetricSpec; onClick?: FilterExpr }[];
  /** A trend of the headline figure drawn across the card (last 12 periods). */
  trend?: { dateField: string; unit: Unit };
}

/** Concentric rings: each value of `dimension` as its share of the total, largest outside. Click filters. */
export interface RingsWidget extends WidgetBase {
  type: "rings";
  dimension: string;
  metric: MetricSpec;
  topN?: number;
  /** Optional figure over the rings ("30% fees cut"). */
  headline?: { metric: MetricSpec; label: string };
  /** Only rows matching this are grouped (a page about one stream). */
  filter?: FilterExpr;
  /** Fixed colours per value, so a value keeps its colour whatever its rank. */
  colors?: Record<string, string>;
  /** Rows without a value make their own ring, named this ("Not recorded"); left out when unset. */
  nullLabel?: string;
}

/** A row of solid cards, one per item: label, figure, a ring for a 0–1 ratio and a small caption. Click filters. */
export interface CardsWidget extends WidgetBase {
  type: "cards";
  /** Leave out cards whose figure is empty or zero in the current selection (another unit's streams). */
  hideEmpty?: boolean;
  /** One card per value of `field` among the rows matching `filter`, largest first, before the fixed `items`: figure = `metric` over that value's rows, text = the first row's `noteField`. */
  each?: { field: string; filter: FilterExpr; metric: MetricSpec; noteField?: string; colors: string[] };
  /** Narrowest a card gets before the row wraps (default 240px). */
  minWidth?: number;
  /** `note` prints that field of the first matching row as the card's explanation; `muted` draws a figure that is not in the total. */
  items: { label: string; /** One plain line under the figure saying what this card is, for a first-time reader. */ hint?: string; metric: MetricSpec; note?: { field: string; filter: FilterExpr }; muted?: string; ring?: MetricSpec; ringLabel?: string; caption?: { metric: MetricSpec; label: string }; onClick?: FilterExpr; color?: string }[];
}

/** A sum the reader can follow: each term with its sign, then the total. `rest` is whatever the total has beyond the terms (shown only when it is not zero), so the line always adds up. */
export interface SumWidget extends WidgetBase {
  type: "sum";
  terms: { label: string; metric: MetricSpec; sign: "+" | "-"; note?: string }[];
  rest?: { label: string; note?: string };
  total: { label: string; metric: MetricSpec };
}

export type Widget = SumWidget | KpiWidget | BarWidget | LineWidget | FunnelWidget | DotsWidget | TableWidget | AuxTableWidget | HeatmapWidget | InsightsWidget | QualityWidget | TextWidget | StoryWidget | MonthsWidget | MapWidget | FlowWidget | SpotlightWidget | WaterfallWidget | TreemapWidget | TicketsWidget | HeroWidget | RingsWidget | CardsWidget;

export interface GridItem { i: string; x: number; y: number; w: number; h: number; minW?: number; minH?: number }

export interface Page {
  id: string;
  title: string;
  /** A page about one business unit: shown when the switcher is on the group or on that unit. */
  unit?: string;
  /** The page exists only while some row matches (a unit's one-off savings page appears with its first line). */
  when?: FilterExpr;
  widgets: Widget[];
  grid: GridItem[];
  hidden?: string[];
}

export interface FilterControl {
  field: string;
  label?: string;
  kind: "select" | "daterange" | "search";
}

export interface Layout {
  version: number;
  pages: Page[];
  filters: FilterControl[];
  /** Field used by the date range control. */
  dateField?: string;
  /** false hides the All/30d/90d/12m chips (a Month select already covers it). */
  datePresets?: boolean;
  /** Business-unit switch in the page header: "all" shows every unit together; each option filters to one unit and tints the page in its colour. */
  switcher?: { field: string; label?: string; all: string; allColor: string; options: { value: string; color: string }[] };
}

export interface Theme {
  name: string;
  clientName?: string;
  primary: string;
  logoUrl?: string | null;
  mode: "dark" | "light" | "system";
  /** Short mark shown when there is no logo, e.g. "AG". */
  monogram?: string;
}

export const DEFAULT_THEME: Theme = { name: "Untitled", primary: "#0f5fd7", mode: "dark", logoUrl: null };
