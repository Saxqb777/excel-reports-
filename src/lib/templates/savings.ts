import type { AuxColumn, AuxSheet, ColumnStats, ColumnValue, Field, FilterExpr, Fix, ParsedSheet, ParsedWorkbook, RawCell, RawRow, SchemaMap } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";
import { parseLooseDate } from "@/lib/excel/parse";
import { buildValueMap } from "@/lib/schema/infer";
import type { MetricSpec } from "@/lib/engine/metrics";
import type { Layout, Widget } from "@/lib/dashboard/types";
import { BMB_STREAM, BMB_UNIT, SHEET_RATE, bmbOtherSheets, isBmbExportSheet, readBmb, type BmbResult } from "./bmb";
import { RESILIENCE_STREAM, WAIVER_STREAM, claimMatch, isAafbFreightSheet, readAafbFreight, type AafbFreight } from "./aafbFreight";
import { OTHER_STREAM, TREATMENT, isOtherSavingsSheet, otherRecon, readOtherSavings, type OtherLine } from "./otherSavings";
import { GRAND_MILLS_UNIT, PORT_STREAM, RATE_STATUS, rateAux, rateLine, rateRecon, readRateSavings, type RateSavings } from "./rateSavings";
import { TRACK_STREAM, readAafbShipments } from "./aafbShipments";
import { ALFOAH_STREAM, ALFOAH_UNIT, alFoahRecon, isAlFoahFreightSheet, readAlFoah, type AlFoahResult } from "./alfoah";
import { IMPORT_STREAM, transitOf, blsToResult, inputAux, isBmbTemplateExport, isBmbTemplateImport, isBmbTemplateSheet, readTemplateBls, readTemplateImports, type BmbImport } from "./bmbTemplate";

/**
 * Savings report: a workbook with one sheet per stream of logistics savings (sea port clearance, road border clearance,
 * spare parts, an earlier log), each listing jobs with the previous and current agent, old and new fees and the saving.
 *
 * The sheets have different columns, so the template merges them into one table, "Savings lines", before the usual
 * pipeline runs (prepareSavingsWorkbook). Columns are recognised by their headers, not by sheet name or position, so a
 * renamed or added stream sheet is picked up. While merging it:
 * - counts nothing from the earlier log (another person's record): it leaves out rows of the earlier log whose BL or invoice number is already on another sheet (the same truck counted
 *   twice), with the reason on the Data quality page;
 * - corrects dates whose day and month were swapped, using the sheet's own Month column as the truth;
 * - normalises agent, port and country names and states the change behind each saving.
 * It also produces a reconciliation of every sheet against the workbook's SUMMARY pivots and a before/after table of
 * fee lines (auxiliary sheets). Contract rate cards pasted as images cannot be read; a transcription can be kept on the
 * project (settings.referenceSheets) and is shown on the reconciliation page.
 */

export const SAVINGS_SHEET = "Savings lines";
const CURRENCY = "AED";

const H = {
  line: "Line", stream: "Stream", source: "Source sheet", sheetRow: "Sheet row", date: "Date", month: "Month", bu: "BU",
  direction: "Import / export", port: "Port or border", route: "Route or location", country: "Country",
  partner: "Supplier or customer", commodity: "Commodity", reference: "BL or invoice", unit: "Container or truck", boe: "BOE",
  prev: "Previous agent", cur: "Current agent", change: "Agent change", initiative: "Initiative", description: "Description",
  oldFee: "Old fee (AED)", newFee: "New fee (AED)", savings: "Savings (AED)", feeChange: "Fee change", units: "Trucks or containers",
  exclude: "Excluded because", notes: "Corrections",
  team: "Unit", status: "Cost status", budgetUsd: "Budget (USD)", spentUsd: "Spent (USD)", savingsUsd: "Savings (USD)", blContainers: "Containers on the BL",
  // Container details (Al Foah export freight rows carry them; other units leave them empty).
  booking: "Booking", incoterms: "Incoterms", vessel: "Vessel", pod: "Port of discharge", ctype: "Container type", loading: "Loading date",
  ets: "Sailing date (ETS)", eta: "ETA", etaRevised: "Revised ETA", delay: "Delay (days)", shipStatus: "Shipment status",
  costCarrier: "Carrier cost (AED)", costTransport: "Transport cost (AED)", costClearance: "Clearance cost (AED)", costDocs: "Documentation (AED)", costExtra: "Additional charges (AED)",
  sales: "Sales person", fpol: "Port of loading (FPOL)", lane: "FPOL → port of discharge", weightT: "Weight (t)", transit: "Transit (days)", planned: "Planned transit (days)",
  late: "Arrived late", onTime: "On time", marginPer: "Margin per container (AED)",
  // Al Ain Food shipment list (tracking only, no savings).
  mode: "Shipping mode", shipUnits: "Containers or trucks shipped", portCharges: "Port and destination charges (AED)",
  // One-off savings: the amount as typed, whether or not it is counted.
  typed: "Amount on the sheet (AED)",
  // BMB import savings: the line that carried the shipment and what the cost is for.
  shipLine: "Shipping line", costType: "Cost type",
} as const;
/** The business unit of the AAFB logistics team's savings report. */
export const AAFB_UNIT = "Al Ain Food";
/** BMB dates for the transit page: the latest arrival (actual, else revised ETA, else ETA) goes in Revised ETA, as Al Foah's does. */
function bmbTransitCells(b: BmbResult["rows"][number]): Record<string, RawCell> {
  const t = transitOf({ date: b.date, eta: b.eta ?? null, etaRevised: b.etaRevised ?? null, arrival: b.arrival ?? null });
  const d = (v: number | null) => (v === null ? null : new Date(v).toISOString());
  const planned = b.date !== null && b.eta != null ? Math.round((b.eta - b.date) / 86400000) : null;
  return {
    [H.ets]: d(b.date), [H.eta]: d(b.eta ?? null), [H.etaRevised]: d(t.arrive), [H.pod]: b.pod ? titleCase(b.pod.trim()) : null,
    [H.transit]: t.transit !== null && t.transit >= 0 ? t.transit : null, [H.planned]: planned !== null && planned >= 0 ? planned : null, [H.delay]: t.delay,
    [H.late]: t.delay === null ? null : t.delay > 0 ? 1 : 0, [H.onTime]: t.delay === null ? null : t.delay > 0 ? 0 : 1,
    [H.shipStatus]: b.arrival != null ? "Arrived" : null,
  };
}
/** Import shipments with a sailing date get the same transit reading: sailing → actual arrival, else ETA; delay against the ETA. */
function importTransitCells(m: BmbImport): Record<string, RawCell> {
  if (m.sailing == null) return {};
  const t = transitOf({ date: m.sailing, eta: m.eta ?? null, etaRevised: null, arrival: m.arrival ?? null });
  const d = (v: number | null) => (v === null ? null : new Date(v).toISOString());
  const delay = m.eta != null && m.arrival != null ? t.delay : null;
  return {
    [H.ets]: d(m.sailing), [H.eta]: d(m.eta ?? null), [H.etaRevised]: d(t.arrive), [H.transit]: t.transit !== null && t.transit >= 0 ? t.transit : null,
    [H.delay]: delay, [H.late]: delay === null ? null : delay > 0 ? 1 : 0, [H.onTime]: delay === null ? null : delay > 0 ? 0 : 1, [H.shipStatus]: m.arrival != null ? "Arrived" : null,
  };
}
const WHERE_NOW = ["Not sailed yet", "At sea", "Arrived"] as const;
export const UNIT_ORDER = [AAFB_UNIT, BMB_UNIT, ALFOAH_UNIT, GRAND_MILLS_UNIT];
const HEADERS: string[] = Object.values(H);

export const STREAMS = { road: "Road border clearance", sea: "Sea port clearance", spare: "Spare parts clearance", inhouse: "In-house customs work", waiver: WAIVER_STREAM, resilience: RESILIENCE_STREAM, bmb: BMB_STREAM, bmbImport: IMPORT_STREAM, alfoah: ALFOAH_STREAM, portRate: PORT_STREAM, other: OTHER_STREAM, track: TRACK_STREAM } as const;
const STREAM_ORDER: string[] = [STREAMS.waiver, STREAMS.resilience, STREAMS.road, STREAMS.sea, STREAMS.spare, STREAMS.inhouse, STREAMS.bmb, STREAMS.bmbImport, STREAMS.alfoah, STREAMS.portRate, STREAMS.other, STREAMS.track];

type Kind = "sea" | "road" | "spare" | "log" | "other";
interface FeeCol { header: string; component: string }
interface SheetMap {
  sheet: ParsedSheet;
  kind: Kind;
  /** Name shown for the sheet (the earlier log is not shown by the name of the person who kept it). */
  label: string;
  prefix: string;
  cols: Partial<Record<"date" | "month" | "bu" | "direction" | "port" | "partner" | "reference" | "unit" | "boe" | "commodity" | "origin" | "prev" | "cur" | "project" | "description" | "savings", string>>;
  oldFees: FeeCol[];
  newFees: FeeCol[];
}

const hk = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function mapSheet(sheet: ParsedSheet): SheetMap | null {
  if (isBmbExportSheet(sheet) || isBmbTemplateSheet(sheet) || isAlFoahFreightSheet(sheet) || isAafbFreightSheet(sheet) || isOtherSavingsSheet(sheet)) return null;
  const hs = sheet.headers;
  const keys = hs.map(hk);
  const pick = (...tests: ((k: string) => boolean)[]) => { for (const t of tests) { const i = keys.findIndex(t); if (i >= 0) return hs[i]; } return undefined; };
  const savings = pick((k) => /^savings\b/.test(k));
  if (!savings) return null;
  const has = (k: string) => keys.includes(k);
  const kind: Kind = has("project name") && has("description") ? "log"
    : has("destination port") || has("boe inspection date") ? "sea"
    : has("truck no") || has("location") ? "road"
    : /spare/i.test(sheet.name) || has("new transportation") ? "spare" : "other";
  const cols: SheetMap["cols"] = {
    date: kind === "sea" ? pick((k) => k === "boe inspection date", (k) => k === "date", (k) => k === "eta") : pick((k) => k === "date", (k) => k === "boe inspection date", (k) => k === "eta"),
    month: pick((k) => k === "month"),
    bu: pick((k) => k === "bu"),
    direction: pick((k) => k.startsWith("import export")),
    port: pick((k) => k === "destination port", (k) => k.startsWith("port"), (k) => k === "location"),
    partner: pick((k) => k.startsWith("supplier name")),
    reference: pick((k) => k.startsWith("bl or invoice"), (k) => k === "invoice number"),
    unit: pick((k) => k.startsWith("container number"), (k) => k === "truck no"),
    boe: pick((k) => k === "boe"),
    commodity: pick((k) => k === "commodity"),
    origin: pick((k) => k === "origin country"),
    prev: pick((k) => /^previous ag/.test(k)),
    cur: pick((k) => /^current ag/.test(k)),
    project: pick((k) => k === "project name"),
    description: pick((k) => k === "description"),
    savings,
  };
  // Without months or dates in its rows a sheet is a scratch calculation (a rate check), not a log of savings.
  if (!cols.month && !cols.date) return null;
  const dated = sheet.rows.filter((r) => monthOf(cols.month ? r.cells[cols.month] ?? null : null) || toMs(cols.date ? r.cells[cols.date] ?? null : null) !== null).length;
  if (dated < Math.max(1, sheet.rows.length / 2)) return null;
  // Fee columns: "Old …" and "New …" by name; other fee-like columns count as old before the first "New" column and
  // as new after it ("HS Code Ammendment" appears in both halves of the spare parts sheet).
  const oldFees: FeeCol[] = [], newFees: FeeCol[] = [];
  let seenNew = false;
  keys.forEach((k, i) => {
    if (hs[i] === savings || k === "boe") return;
    const isNew = /^(new|ew)\b/.test(k) || /^new/.test(k);
    const isOld = /^old\b/.test(k);
    const feeLike = /\b(fee|fees|charge|charges|processing|amendment|ammendment|transportation)\b/.test(k);
    if (!isNew && !isOld && !feeLike) return;
    const col = { header: hs[i], component: component(k) };
    if (isNew) { seenNew = true; newFees.push(col); } else if (isOld || !seenNew) oldFees.push(col); else newFees.push(col);
  });
  const label = kind === "log" ? "Earlier log" : cleanText(sheet.name);
  const prefix = { sea: "SEA", road: "ROAD", spare: "SPARE", log: "LOG", other: label.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "LINE" }[kind];
  return { sheet, kind, label, prefix, cols, oldFees, newFees };
}

function component(k: string): string {
  if (/firs/.test(k)) return "FIRS release";
  if (/inspection/.test(k)) return "Inspection";
  if (/seal/.test(k)) return "Seal";
  if (/document/.test(k)) return "Document collection";
  if (/mofa/.test(k)) return "MOFA attestation";
  if (/\bde\b/.test(k)) return "Duty exemption";
  if (/hs code/.test(k)) return "HS code amendment";
  if (/transport/.test(k)) return "Transportation";
  if (/boe|processing/.test(k)) return "BOE processing";
  return "Agent fee";
}

// ---------- value helpers ----------

const num = (v: RawCell): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") { const t = v.replace(/[, ]/g, "").replace(/^aed/i, ""); if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t); }
  return null;
};
const text = (v: RawCell): string | null => {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  const t = cleanText(typeof v === "number" ? String(v) : v);
  return t || null;
};
const DAY = 86400000;
function toMs(v: RawCell): number | null {
  if (typeof v === "number") return v > 20000 && v < 80000 ? Math.round((v - 25569) * DAY) : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) { const t = Date.parse(s); return Number.isNaN(t) ? null : t; }
  return parseLooseDate(s);
}
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const isoDt = (t: number | null) => (t === null ? null : new Date(t).toISOString());
/** Spacing around "&" and inside brackets, as typed in free-text labels ("DM& ADAFSA ( Service Fee)"). */
const tidy = (s: string | null) => (s ? s.replace(/\s*&\s*/g, " & ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\s+/g, " ").trim() : s);
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (_, p, c) => p + c.toUpperCase());

function monthOf(v: RawCell): { m: number; y: number | null } | null {
  if (v === null) return null;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) { const d = new Date(v); return { m: d.getUTCMonth(), y: d.getUTCFullYear() }; }
  if (typeof v === "number" && v > 20000 && v < 80000) { const d = new Date(toMs(v)!); return { m: d.getUTCMonth(), y: d.getUTCFullYear() }; }
  const s = String(v).trim().toLowerCase();
  const i = MONTHS.indexOf(s.slice(0, 3));
  if (i < 0) return null;
  const y = /(\d{4})/.exec(s)?.[1];
  return { m: i, y: y ? +y : null };
}

const ACRONYMS = new Set(["oocl", "ars", "dhl", "dsv", "gsl", "inl", "dp", "dpw", "msc", "cma", "cgm"]);
function agentName(v: RawCell): string | null {
  const t = text(v);
  if (!t) return null;
  const x = t.toLowerCase().replace(/agnet/g, "agent").replace(/felex/g, "flex").replace(/sahel/g, "sahal").replace(/\s+/g, " ").trim();
  if (/^(self|in ?house|inhouse|own team|agthia)$/.test(x)) return "In-house";
  return x.split(" ").map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w === "&" ? "&" : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}

function direction(v: RawCell): string | null {
  const k = hk(text(v) ?? "");
  if (!k) return null;
  if (k === "import") return "Import";
  if (k === "export") return "Export";
  if (k === "re export" || k === "reexport") return "Re-export";
  // At the Sila border "Exit" is a truck leaving the UAE (an export), "Entry" one coming in.
  if (k === "exit") return "Export";
  if (k === "entry") return "Import";
  return titleCase(k);
}

const PORTS: [RegExp, string][] = [
  [/jebel ali|jafza/, "Jebel Ali"], [/khalifa/, "Khalifa Port"], [/khor ?fakkan/, "Khor Fakkan"], [/fujairah/, "Fujairah"],
  [/\bauh\b|abu ?dhabi/, "Abu Dhabi"], [/\bdxb\b|dubai/, "Dubai"], [/\bajm\b|ajman/, "Ajman"], [/sharjah|\bshj\b/, "Sharjah"], [/sila/, "Sila border"],
];
function portName(v: RawCell): string | null {
  const t = text(v);
  if (!t) return null;
  const k = hk(t);
  for (const [re, name] of PORTS) if (re.test(k)) return name;
  // A code with digits in the port column is a reference typed in the wrong cell, not a port.
  return /\d/.test(t) ? null : titleCase(t);
}

const COUNTRIES: [RegExp, string][] = [
  [/\bi?saud\w*|\bsau\b|\bksa\b/, "Saudi Arabia"], [/kuwait/, "Kuwait"], [/bahr\w*|bahrin/, "Bahrain"], [/jord\w*/, "Jordan"],
  [/eg[yi]\w*pt/, "Egypt"], [/\bturk(ey|iye|i)\b/, "Turkey"], [/\boman\b/, "Oman"], [/\bqat[ae]r\b/, "Qatar"], [/india/, "India"],
  [/pakist\w*|pakisthan/, "Pakistan"], [/belgium/, "Belgium"], [/norway/, "Norway"], [/australia/, "Australia"],
  [/thailand/, "Thailand"], [/serbia/, "Serbia"], [/spain/, "Spain"], [/viet ?nam/, "Vietnam"], [/china/, "China"],
  [/\bital(y|ia)\b/, "Italy"], [/netherlands|holland/, "Netherlands"], [/france/, "France"], [/germany/, "Germany"],
  [/\busa\b|united states/, "United States"], [/\buk\b|united kingdom/, "United Kingdom"], [/lebanon/, "Lebanon"],
  [/iraq/, "Iraq"], [/yemen/, "Yemen"], [/syria/, "Syria"], [/sri lanka/, "Sri Lanka"], [/bangladesh/, "Bangladesh"],
  [/brazil/, "Brazil"], [/argentina/, "Argentina"], [/ukraine/, "Ukraine"], [/russia/, "Russia"], [/new zealand/, "New Zealand"],
  [/canada/, "Canada"], [/south africa/, "South Africa"], [/kenya/, "Kenya"], [/indonesia/, "Indonesia"], [/malaysia/, "Malaysia"],
  [/philippines/, "Philippines"], [/greece/, "Greece"], [/poland/, "Poland"], [/denmark/, "Denmark"], [/ireland/, "Ireland"],
];
const HOME = /\b(uae|abu ?dhabi|abudabi|dubai|sharjah|ajman|al ain|emirates)\b/;
function countryOf(v: RawCell): string | null {
  const t = text(v);
  if (!t) return null;
  const k = hk(t);
  for (const [re, name] of COUNTRIES) if (re.test(k)) return name;
  const first = hk(t.split(/\s*-\s*/)[0]);
  return first && !HOME.test(first) ? titleCase(first) : null;
}

const refKey = (v: RawCell): string | null => {
  const t = text(v);
  if (!t) return null;
  const k = t.toUpperCase().replace(/\.0+$/, "").replace(/[^A-Z0-9]/g, "");
  return k.length >= 4 ? k : null;
};
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

// ---------- merge ----------

interface SheetResult { map: SheetMap; rows: number; sheetSavings: number; counted: number; countedSavings: number; dupRows: number; dupSavings: number; dupOn: Map<string, number>; mismatchRows: number; mismatchSum: number; dateFixes: number; lateRows: number; lateMax: number | null; zeroRows: number; leftOut: number; leftOutSavings: number }
interface MergeInfo { results: SheetResult[]; fees: Map<string, Map<string, { old: number; new: number; lines: number }>>; summary: { title: string; total: number }[]; bmb: BmbResult | null; others: Record<string, ColumnValue>[]; imports: BmbImport[]; template: boolean; alfoah: AlFoahResult | null; freight: AafbFreight | null; other: OtherLine[]; rate: RateSavings | null }
const merged = new WeakMap<ParsedSheet, MergeInfo>();

export function savingsSheets(wb: ParsedWorkbook): SheetMap[] {
  return wb.sheets.filter((s) => s.name !== SAVINGS_SHEET).map(mapSheet).filter((m): m is SheetMap => m !== null);
}

/** Adds the merged "Savings lines" sheet to a workbook that has savings sheets, and makes it the primary sheet. */
export function prepareSavingsWorkbook(wb: ParsedWorkbook): ParsedWorkbook {
  if (wb.sheets.some((s) => s.name === SAVINGS_SHEET)) return wb;
  const maps = savingsSheets(wb);
  const bmbSheet = wb.sheets.find((s) => s.name !== SAVINGS_SHEET && isBmbExportSheet(s));
  // The BMB upload template (one row per BL on "Export", import savings on "Import").
  const tplExport = wb.sheets.find((s) => s.name !== SAVINGS_SHEET && isBmbTemplateExport(s));
  const tplImport = wb.sheets.find((s) => s.name !== SAVINGS_SHEET && isBmbTemplateImport(s));
  const alfoahSheet = wb.sheets.find((s) => s.name !== SAVINGS_SHEET && isAlFoahFreightSheet(s));
  // An Al Foah workbook carries no savings sheets of its own; its pivots must not be read as Al Ain Food savings.
  if (alfoahSheet) maps.length = 0;
  // The savings sheet with waivers, credit notes and the resilience programme, and the sheets behind it.
  const freight = alfoahSheet ? null : readAafbFreight(wb);
  // One-off savings and forecasts typed one amount per line ("General Savings").
  const other = readOtherSavings(wb);
  // A standard rate per shipment, times the shipments (no list behind it).
  const rate = readRateSavings(wb);
  if (maps.length === 0 && !other.length && !rate && !freight && !bmbSheet && !tplExport && !tplImport && !alfoahSheet) return wb;
  // The most common year across the dates, for month labels on rows without a date.
  const years = new Map<number, number>();
  for (const m of maps) for (const r of m.sheet.rows) { const t = m.cols.date ? toMs(r.cells[m.cols.date] ?? null) : null; if (t) { const y = new Date(t).getUTCFullYear(); years.set(y, (years.get(y) ?? 0) + 1); } }
  const defaultYear = [...years.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? new Date().getUTCFullYear();

  // References on the maintained sheets, so the earlier log does not count a truck or container twice.
  const seen = new Map<string, string>();
  for (const m of maps) {
    if (m.kind === "log") continue;
    for (const r of m.sheet.rows) for (const h of [m.cols.reference, m.cols.unit]) {
      const k = h ? refKey(r.cells[h] ?? null) : null;
      if (k && !seen.has(k)) seen.set(k, `${m.label} row ${r.row}`);
    }
  }

  // Road clearances are charged per truck, and one row can clear several trucks (225, 450, 675… AED): the sheet's most
  // common old fee is the price of one truck, so trucks per row = old fee ÷ that fee.
  const perTruck = new Map<SheetMap, number>();
  for (const m of maps) {
    if (m.kind !== "road") continue;
    const counts = new Map<number, number>();
    for (const r of m.sheet.rows) { const o = m.oldFees.reduce((a, f) => a + (num(r.cells[f.header] ?? null) ?? 0), 0); if (o > 0) counts.set(o, (counts.get(o) ?? 0) + 1); }
    const mode = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (mode) perTruck.set(m, mode);
  }
  const rows: RawRow[] = [];
  const results: SheetResult[] = [];
  const fees: MergeInfo["fees"] = new Map();
  let n = 0;
  for (const m of maps) {
    const res: SheetResult = { map: m, rows: 0, sheetSavings: 0, counted: 0, countedSavings: 0, dupRows: 0, dupSavings: 0, dupOn: new Map(), mismatchRows: 0, mismatchSum: 0, dateFixes: 0, lateRows: 0, lateMax: null, zeroRows: 0, leftOut: 0, leftOutSavings: 0 };
    const dates = fixDates(m);
    m.sheet.rows.forEach((r, ri) => {
      const c = (h?: string): RawCell => (h ? r.cells[h] ?? null : null);
      const oldParts = m.oldFees.map((f) => ({ f, v: num(c(f.header)) }));
      const newParts = m.newFees.map((f) => ({ f, v: num(c(f.header)) }));
      const hasFees = oldParts.some((p) => p.v !== null) || newParts.some((p) => p.v !== null);
      const stated = num(c(m.cols.savings));
      // A fee typed as text ("x") breaks the row's Savings formula: it counts as 0, as the owner's corrected sheet does, and is noted.
      const noFee = stated === null ? [...oldParts, ...newParts].find((p) => p.v === null && text(c(p.f.header)) !== null) : undefined;
      const oldFee = hasFees ? oldParts.reduce((a, p) => a + (p.v ?? 0), 0) : null;
      const newFee = hasFees ? newParts.reduce((a, p) => a + (p.v ?? 0), 0) : null;
      if (stated === null && !hasFees) return;
      const savings = stated ?? (oldFee ?? 0) - (newFee ?? 0);
      res.rows++;
      res.sheetSavings += savings;
      if (stated !== null && hasFees && Math.abs((oldFee ?? 0) - (newFee ?? 0) - stated) > 0.5) { res.mismatchRows++; res.mismatchSum += (oldFee ?? 0) - (newFee ?? 0) - stated; }

      const { date, notes } = dates[ri];
      const mo = monthOf(c(m.cols.month));
      const year = mo?.y ?? (date !== null ? new Date(date).getUTCFullYear() : defaultYear);
      const monthIdx = mo?.m ?? (date !== null ? new Date(date).getUTCMonth() : null);
      const month = monthIdx === null ? null : Date.UTC(year, monthIdx, 1);

      const prev = agentName(c(m.cols.prev)), cur = agentName(c(m.cols.cur));
      const description = text(c(m.cols.description));
      const project = tidy(text(c(m.cols.project)));
      const sila = /sila/i.test(description ?? "") || /sila/i.test(project ?? "");
      const agentFee = /agent fee/i.test(project ?? "");
      const stream = m.kind === "road" ? STREAMS.road : m.kind === "sea" ? STREAMS.sea : m.kind === "spare" ? STREAMS.spare
        : m.kind === "log" ? (agentFee || sila ? STREAMS.road : STREAMS.inhouse) : titleCase(m.label);
      const initiative = m.kind === "road" || (m.kind === "log" && (agentFee || sila)) ? (sila ? "Sila border: clearance agent changed" : "Border clearance agent changed")
        : m.kind === "sea" ? (cur === "In-house" ? "Port clearance taken in-house" : cur ? `Port clearance moved to ${cur}` : "Port clearance at new rates")
        : m.kind === "spare" ? "Spare parts clearance at new rates"
        : project ?? description ?? `${m.label} savings`;
      const port = m.kind === "road" ? (sila || /sila/i.test(String(c(m.cols.port) ?? "")) ? "Sila border" : "Land border") : portName(c(m.cols.port));
      const route = m.kind === "road" || m.kind === "spare" ? text(c(m.cols.port)) : null;
      const country = m.kind === "sea" ? countryOf(c(m.cols.origin)) : m.kind === "road" ? countryOf(c(m.cols.port)) : null;
      const change = prev && cur ? `${prev} → ${cur}` : prev ? `${prev} → new rates` : cur ? `→ ${cur}` : null;

      // The earlier log repeats trucks and containers already listed on the maintained sheets.
      let exclude: string | null = null;
      if (m.kind === "log") {
        for (const h of [m.cols.reference, m.cols.unit]) {
          const k = h ? refKey(c(h)) : null;
          const on = k ? seen.get(k) : undefined;
          if (on) { exclude = `Already counted on ${on} (same reference ${text(c(h)) ?? k})`; break; }
        }
      }
      // The rest of the earlier log is another person's record, not part of the savings sheet: listed, never counted.
      const oldLog = m.kind === "log" && !exclude;
      if (oldLog) {
        exclude = "Earlier log, not part of the current savings report; not counted";
        res.leftOut++; res.leftOutSavings += savings;
      } else if (exclude) {
        res.dupRows++; res.dupSavings += savings;
        const sheetName = exclude.replace(/^Already counted on (.+?) row .*/, "$1");
        res.dupOn.set(sheetName, (res.dupOn.get(sheetName) ?? 0) + 1);
      } else {
        res.counted++; res.countedSavings += savings; res.dateFixes += notes.length;
        if (savings === 0) res.zeroRows++;
        // A date in a later month than the row's Month column (rows dated 1–4 Dec typed under November): the row is
        // counted in the Month column's month, and the reconciliation says so.
        if (date !== null && month !== null && date >= Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1)) { res.lateRows++; res.lateMax = Math.max(res.lateMax ?? 0, date); }
        const byComp = fees.get(stream) ?? new Map();
        fees.set(stream, byComp);
        const comps = new Set([...oldParts, ...newParts].map((p) => p.f.component));
        for (const comp of comps) {
          const o = oldParts.filter((p) => p.f.component === comp).reduce((a, p) => a + (p.v ?? 0), 0);
          const nw = newParts.filter((p) => p.f.component === comp).reduce((a, p) => a + (p.v ?? 0), 0);
          if (o === 0 && nw === 0) continue;
          const e = byComp.get(comp) ?? { old: 0, new: 0, lines: 0 };
          e.old += o; e.new += nw; e.lines++;
          byComp.set(comp, e);
        }
      }

      if (noFee) notes.push({ field: noFee.f.header, from: text(c(noFee.f.header)) ?? "", to: "0", reason: "The fee is typed as text, which breaks the Savings formula on this row; counted as no fee, so the saving is the old fee" });
      const cells: Record<string, RawCell> = {
        [H.line]: `${m.prefix}-${r.row}`, [H.stream]: stream, [H.source]: m.label, [H.sheetRow]: String(r.row),
        [H.date]: date === null ? null : new Date(date).toISOString(), [H.month]: month === null ? null : new Date(month).toISOString(),
        [H.bu]: text(c(m.cols.bu)), [H.direction]: direction(c(m.cols.direction)), [H.port]: port, [H.route]: route, [H.country]: country,
        [H.partner]: text(c(m.cols.partner)), [H.commodity]: text(c(m.cols.commodity)), [H.reference]: text(c(m.cols.reference)),
        [H.unit]: text(c(m.cols.unit)), [H.boe]: text(c(m.cols.boe)), [H.prev]: prev, [H.cur]: cur, [H.change]: change, [H.initiative]: initiative,
        [H.description]: description, [H.oldFee]: oldFee, [H.newFee]: newFee, [H.savings]: savings,
        [H.feeChange]: oldFee !== null && newFee !== null ? `${fmt(oldFee)} → ${fmt(newFee)}` : null,
        [H.units]: perTruck.has(m) && oldFee ? Math.max(1, Math.round(oldFee / perTruck.get(m)!)) : 1,
        [H.exclude]: exclude, [H.notes]: notes.length ? JSON.stringify(notes) : null,
        [H.team]: AAFB_UNIT, [H.status]: null, [H.budgetUsd]: null, [H.spentUsd]: null, [H.savingsUsd]: null, [H.blContainers]: null,
      };
      rows.push({ row: ++n, cells });
    });
    results.push(res);
  }

  if (freight) for (const f of freight.rows) {
    const month = f.date === null ? null : Date.UTC(new Date(f.date).getUTCFullYear(), new Date(f.date).getUTCMonth(), 1);
    const iso8 = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    const cells: Record<string, RawCell> = {
      ...Object.fromEntries(HEADERS.map((h) => [h, null])),
      [H.line]: f.line, [H.stream]: f.stream, [H.source]: f.source, [H.sheetRow]: String(f.sheetRow), [H.date]: iso8(f.date), [H.month]: iso8(month),
      [H.bu]: "AAFB", [H.direction]: "Import", [H.port]: portName(f.pod), [H.route]: f.route, [H.country]: f.country, [H.partner]: f.partner, [H.commodity]: f.commodity,
      [H.reference]: f.reference, [H.unit]: f.unit, [H.prev]: f.prev, [H.cur]: f.cur, [H.change]: `${f.prev} → ${f.cur}`, [H.initiative]: f.initiative, [H.description]: f.typedStatus,
      [H.oldFee]: f.old, [H.newFee]: f.paid, [H.savings]: f.saving, [H.feeChange]: `${fmt(f.old)} → ${fmt(f.paid)}`, [H.units]: f.units,
      [H.notes]: f.note ? JSON.stringify([{ field: "Truck", from: f.unit ?? "", to: "kept", reason: f.note }]) : null,
      [H.team]: AAFB_UNIT, [H.status]: f.proof, [H.loading]: iso8(f.loading), [H.eta]: iso8(f.eta), [H.pod]: f.pod, [H.shipStatus]: f.status,
    };
    const byComp = fees.get(f.stream) ?? new Map();
    fees.set(f.stream, byComp);
    const e = byComp.get(f.initiative) ?? { old: 0, new: 0, lines: 0 };
    e.old += f.old; e.new += f.paid; e.lines++;
    byComp.set(f.initiative, e);
    rows.push({ row: ++n, cells });
  }

  // The list of import shipments: dates, containers and port charges, no savings.
  if (!alfoahSheet) for (const x of readAafbShipments(wb)) {
    const month = x.arrival === null ? null : Date.UTC(new Date(x.arrival).getUTCFullYear(), new Date(x.arrival).getUTCMonth(), 1);
    rows.push({ row: ++n, cells: {
      ...Object.fromEntries(HEADERS.map((h) => [h, null])),
      [H.line]: x.line, [H.stream]: TRACK_STREAM, [H.source]: x.sheet, [H.sheetRow]: String(x.sheetRow), [H.date]: isoDt(x.arrival), [H.month]: isoDt(month),
      [H.bu]: "AAFB", [H.direction]: "Import", [H.port]: x.pod, [H.route]: x.route, [H.country]: x.country, [H.partner]: x.supplier, [H.commodity]: x.goods, [H.reference]: x.bl,
      [H.cur]: x.carrier, [H.notes]: x.notes.length ? JSON.stringify(x.notes) : null, [H.team]: AAFB_UNIT, [H.incoterms]: x.incoterm, [H.vessel]: x.vessel, [H.pod]: x.pod, [H.fpol]: x.fpol, [H.lane]: x.route,
      [H.ets]: isoDt(x.departure), [H.etaRevised]: isoDt(x.arrival), [H.transit]: x.transit, [H.shipStatus]: x.status, [H.mode]: x.mode, [H.shipUnits]: x.units, [H.portCharges]: x.charges,
    } });
  }

  // BMB export freight: one line per container, the BL's budget, cost and saving spread over its containers.
  const bmb = tplExport ? (() => { const bls = readTemplateBls(tplExport); return { ...blsToResult(bls, cleanText(tplExport.name)), blList: bls }; })() : bmbSheet ? readBmb(bmbSheet) : tplImport ? { ...blsToResult([], "Export"), blList: [] } : null;
  const imports = tplImport ? readTemplateImports(tplImport) : [];
  if (bmb) for (const b of bmb.rows) {
    const aed = (x: number | null) => (x === null ? null : Math.round(x * SHEET_RATE * 100) / 100);
    const cur = b.carrier ? `${b.carrier}${b.forwarder ? ` (${b.forwarder})` : ""}` : null;
    const counted = b.savingUsd !== null;
    const month = b.date === null ? null : Date.UTC(new Date(b.date).getUTCFullYear(), new Date(b.date).getUTCMonth(), 1);
    const cells: Record<string, RawCell> = {
      [H.line]: b.line, [H.stream]: BMB_STREAM, [H.source]: bmb.sheetName, [H.sheetRow]: String(b.sheetRow),
      [H.date]: b.date === null ? null : new Date(b.date).toISOString(), [H.month]: month === null ? null : new Date(month).toISOString(),
      [H.bu]: BMB_UNIT, [H.direction]: "Export", [H.port]: b.pol, [H.route]: b.pol && b.pod ? `${b.pol} → ${titleCase(b.pod.trim())}` : null, [H.country]: b.country,
      [H.partner]: b.customer, [H.commodity]: b.goods ? titleCase(b.goods) : null, [H.reference]: b.bl, [H.unit]: b.container, [H.team]: BMB_UNIT, [H.boe]: null,
      [H.prev]: "Approved budget", [H.cur]: cur, [H.change]: cur ? `Budget → ${cur}` : null,
      [H.initiative]: b.status === "Invoiced" ? "Export freight under the approved budget" : b.status === "Agreed rate, not invoiced yet" ? "Agreed freight rate under the budget" : "Freight cost not recorded yet",
      [H.description]: b.invoice ? `Invoice ${b.invoice}` : null,
      [H.oldFee]: counted ? aed(b.budgetUsd) : null, [H.newFee]: counted ? aed(b.spentUsd) : null, [H.savings]: counted ? aed(b.savingUsd) : null,
      [H.feeChange]: counted && b.budgetUsd !== null && b.spentUsd !== null ? `${fmt(b.budgetUsd)} → ${fmt(b.spentUsd)} USD` : null,
      [H.units]: 1, [H.exclude]: null, [H.notes]: b.notes.length ? JSON.stringify(b.notes) : null,
      [H.status]: b.status, [H.budgetUsd]: b.budgetUsd === null ? null : Math.round(b.budgetUsd * 100) / 100, [H.spentUsd]: b.spentUsd === null ? null : Math.round(b.spentUsd * 100) / 100,
      [H.savingsUsd]: b.savingUsd === null ? null : Math.round(b.savingUsd * 100) / 100, [H.blContainers]: b.containers,
      ...bmbTransitCells(b),
    };
    rows.push({ row: ++n, cells });
  }
  // BMB import savings: one line per shipment, before against after (old vs new cost, or quoted vs paid).
  imports.forEach((m, i) => {
    const month = m.date === null ? null : Date.UTC(new Date(m.date).getUTCFullYear(), new Date(m.date).getUTCMonth(), 1);
    const [prev, cur] = (m.change ?? "").split(/\s*(?:→|->|>)\s*/);
    const saving = m.before !== null || m.after !== null ? Math.round(((m.before ?? 0) - (m.after ?? 0)) * 100) / 100 : null;
    const cells: Record<string, RawCell> = {
      [H.line]: `BMB-IMP-${m.sheetRow ?? i + 1}`, [H.stream]: IMPORT_STREAM, [H.source]: tplImport ? cleanText(tplImport.name) : "Import", [H.sheetRow]: String(m.sheetRow ?? i + 1),
      [H.date]: m.date === null ? null : new Date(m.date).toISOString(), [H.month]: month === null ? null : new Date(month).toISOString(),
      [H.bu]: BMB_UNIT, [H.direction]: "Import", [H.port]: m.port, [H.route]: m.origin && m.port ? `${m.origin} → ${m.port}` : null, [H.country]: m.origin,
      [H.partner]: m.supplier, [H.commodity]: m.product ?? null, [H.reference]: m.ref, [H.unit]: m.containerNos ?? null, [H.team]: BMB_UNIT, [H.boe]: null,
      [H.prev]: m.change && cur ? prev || null : m.type === "Quoted vs paid" ? "Quote" : null, [H.cur]: m.change && cur ? cur : m.type === "Quoted vs paid" ? "Paid" : null,
      [H.change]: m.change ?? (m.type === "Quoted vs paid" ? "Quote → paid" : null), [H.initiative]: m.type ?? "Import saving", [H.description]: m.note,
      [H.oldFee]: m.before, [H.newFee]: m.after, [H.savings]: saving, [H.feeChange]: m.before !== null && m.after !== null ? `${fmt(m.before)} → ${fmt(m.after)}` : null,
      [H.units]: m.units ?? 1, [H.exclude]: null, [H.notes]: null, [H.status]: null, [H.budgetUsd]: null, [H.spentUsd]: null, [H.savingsUsd]: null, [H.blContainers]: null,
      [H.mode]: m.mode, [H.shipLine]: m.carrier ?? null, [H.costType]: m.costType ?? null, [H.fpol]: m.pol ?? null, [H.pod]: m.port,
      ...importTransitCells(m),
    };
    rows.push({ row: ++n, cells });
  });
  // Al Foah export freight: one line per container, the margin between the price given to sales and the cost, as typed.
  const alfoah = alfoahSheet ? readAlFoah(alfoahSheet, wb) : null;
  if (alfoah) for (const a of alfoah.rows) {
    const month = a.date === null ? null : Date.UTC(new Date(a.date).getUTCFullYear(), new Date(a.date).getUTCMonth(), 1);
    const cells: Record<string, RawCell> = {
      [H.line]: a.line, [H.stream]: ALFOAH_STREAM, [H.source]: alfoah.sheetName, [H.sheetRow]: String(a.sheetRow),
      [H.date]: a.date === null ? null : new Date(a.date).toISOString(), [H.month]: month === null ? null : new Date(month).toISOString(),
      [H.bu]: ALFOAH_UNIT, [H.direction]: "Export", [H.port]: a.pol, [H.route]: a.pol && (a.pod || a.country) ? `${a.pol} → ${a.pod ?? a.country}` : null, [H.country]: a.country,
      [H.partner]: a.customer, [H.commodity]: a.product ? titleCase(a.product) : null, [H.reference]: a.bl ?? (a.booking ? `Booking ${a.booking}` : null),
      [H.unit]: a.container ?? `Row ${a.sheetRow} · no container yet`, [H.team]: ALFOAH_UNIT, [H.boe]: null,
      [H.prev]: "Price given to sales", [H.cur]: a.carrier, [H.change]: a.carrier ? `Price given to sales → ${a.carrier}` : "Price given to sales → cost",
      [H.initiative]: a.margin === null ? "No margin typed yet" : a.margin < 0 ? "Freight above the price given to sales" : a.margin === 0 ? "Freight at the price given to sales" : "Freight below the price given to sales",
      [H.description]: [a.incoterms, a.status].filter(Boolean).join(" · ") || null,
      [H.oldFee]: a.given, [H.newFee]: a.cost, [H.savings]: a.margin, [H.feeChange]: a.given !== null && a.cost !== null ? `${fmt(a.given)} → ${fmt(a.cost)}` : null,
      [H.units]: 1, [H.exclude]: null, [H.notes]: a.note ? JSON.stringify([{ field: "Margin", from: "as typed", to: "kept", reason: a.note }]) : null,
      [H.status]: null, [H.budgetUsd]: null, [H.spentUsd]: null, [H.savingsUsd]: null, [H.blContainers]: null,
      [H.booking]: a.booking, [H.incoterms]: a.incoterms, [H.vessel]: a.vessel, [H.pod]: a.pod, [H.ctype]: a.containerType,
      [H.loading]: isoDt(a.loading), [H.ets]: isoDt(a.ets), [H.eta]: isoDt(a.eta), [H.etaRevised]: isoDt(a.etaRevised), [H.delay]: a.delay, [H.shipStatus]: a.status,
      [H.costCarrier]: a.costs.carrier, [H.costTransport]: a.costs.transport, [H.costClearance]: a.costs.clearance, [H.costDocs]: a.costs.docs, [H.costExtra]: a.costs.extra,
      [H.sales]: a.sales, [H.fpol]: a.fpol, [H.lane]: a.fpol && (a.pod || a.country) ? `${a.fpol} → ${a.pod ?? a.country}` : null, [H.weightT]: a.weightT,
      [H.transit]: a.transit, [H.planned]: a.planned, [H.late]: a.late, [H.onTime]: a.late === null ? null : 1 - a.late, [H.marginPer]: a.margin,
    };
    const notes = [...(a.note ? [{ field: "Margin", from: "as typed", to: "kept", reason: a.note }] : []), ...a.fixes];
    cells[H.notes] = notes.length ? JSON.stringify(notes) : null;
    rows.push({ row: ++n, cells });
  }
  for (const o of other) rows.push({ row: ++n, cells: {
    ...Object.fromEntries(HEADERS.map((h) => [h, null])),
    [H.line]: o.line, [H.stream]: OTHER_STREAM, [H.source]: o.sheet, [H.sheetRow]: String(o.row), [H.bu]: o.unit, [H.team]: o.unit,
    [H.initiative]: o.title, [H.description]: o.detail, [H.status]: o.treatment, [H.typed]: o.amount, [H.savings]: o.treatment === TREATMENT.counted ? o.amount : null,
  } });
  // One line per cost item. The containers are shared over the lines, so the unit's containers and its saving per container add up.
  if (rate) for (const it of rate.items) {
    const l = rateLine(rate, it);
    rows.push({ row: ++n, cells: {
      ...Object.fromEntries(HEADERS.map((h) => [h, null])),
      [H.line]: `GM-${it.row}`, [H.stream]: PORT_STREAM, [H.source]: rate.sheet, [H.sheetRow]: String(it.row), [H.bu]: GRAND_MILLS_UNIT, [H.team]: GRAND_MILLS_UNIT, [H.direction]: "Import", [H.port]: rate.after,
      [H.prev]: rate.before, [H.cur]: rate.after, [H.change]: `${rate.before} → ${rate.after}`, [H.initiative]: it.title, [H.description]: l.detail, [H.status]: RATE_STATUS,
      [H.oldFee]: l.before, [H.newFee]: l.after, [H.savings]: l.saving, [H.feeChange]: `${fmt(l.before)} → ${fmt(l.after)}`, [H.units]: rate.containers / rate.items.length, [H.shipUnits]: rate.shipments, [H.typed]: l.per,
    } });
  }
  const sheet: ParsedSheet = { name: SAVINGS_SHEET, headerRow: 1, headers: HEADERS, rows, stats: statsFor(HEADERS, rows), validations: {}, totalRowsInSheet: rows.length + 1 };
  merged.set(sheet, { results, fees, summary: summaryTotals(wb), bmb, others: bmb && !tplExport ? bmbOtherSheets(wb) : [], imports, template: Boolean(tplExport || tplImport), alfoah, freight, other, rate });
  return { ...wb, sheets: [sheet, ...wb.sheets], primary: 0 };
}

/**
 * Dates of a sheet, corrected in two passes, each correction noted for the Data quality page:
 * 1. day and month swapped (Excel read "3/10" as 10 March) when the swap matches the row's Month column;
 * 2. a run of rows whose year differs from the rows on either side (typed 2025, or 2027, 2028… from dragging a date
 *    down) takes the neighbours' year when that puts the dates between the neighbours.
 */
function fixDates(m: SheetMap): { date: number | null; notes: Omit<Fix, "row">[] }[] {
  const out = m.sheet.rows.map((r) => {
    const notes: Omit<Fix, "row">[] = [];
    const mo = monthOf(m.cols.month ? r.cells[m.cols.month] ?? null : null);
    let date = toMs(m.cols.date ? r.cells[m.cols.date] ?? null : null);
    if (date !== null && mo) {
      const d = new Date(date);
      if (d.getUTCMonth() !== mo.m && d.getUTCDate() - 1 === mo.m && d.getUTCDate() <= 12) {
        const swapped = Date.UTC(d.getUTCFullYear(), d.getUTCDate() - 1, d.getUTCMonth() + 1);
        if (new Date(swapped).getUTCDate() === d.getUTCMonth() + 1) {
          notes.push({ field: "Date", from: iso(date), to: iso(swapped), reason: `Day and month were swapped; the Month column says ${MONTH_NAMES[mo.m]}` });
          date = swapped;
        }
      }
    }
    return { date, notes };
  });
  const yearOf = (i: number) => { const t = out[i].date; return t === null ? null : new Date(t).getUTCFullYear(); };
  const prevDated = (i: number) => { for (let j = i - 1; j >= 0; j--) if (out[j].date !== null) return j; return -1; };
  for (let i = 0; i < out.length; i++) {
    const y = yearOf(i);
    if (y === null) continue;
    const p = prevDated(i);
    if (p < 0 || yearOf(p) === y) continue;
    const want = yearOf(p)!;
    // The run of dated rows whose year is not the previous row's year.
    let end = i;
    for (let j = i + 1; j < out.length; j++) { if (out[j].date === null) continue; if (yearOf(j) === want) break; end = j; }
    let next = -1;
    for (let j = end + 1; j < out.length; j++) if (out[j].date !== null) { next = j; break; }
    if (next < 0 || yearOf(next) !== want || end - i > 50) { i = end; continue; }
    const lo = out[p].date! - 45 * DAY, hi = out[next].date! + 45 * DAY;
    for (let j = i; j <= end; j++) {
      const t = out[j].date;
      if (t === null) continue;
      const d = new Date(t);
      const moved = Date.UTC(want, d.getUTCMonth(), d.getUTCDate());
      if (moved < lo || moved > hi) continue;
      out[j].notes.push({ field: "Date", from: iso(t), to: iso(moved), reason: `Year typed as ${d.getUTCFullYear()}; the rows around it are ${want}` });
      out[j].date = moved;
    }
    i = end;
  }
  return out;
}

function statsFor(headers: string[], rows: RawRow[]): ColumnStats[] {
  return headers.map((header, index) => {
    const st: ColumnStats = { header, index, nonEmpty: 0, numbers: 0, dates: 0, booleans: 0, strings: 0, distinct: 0, avgLength: 0, samples: [] };
    const distinct = new Set<string>();
    let len = 0;
    for (const r of rows) {
      const v = r.cells[header];
      if (v === null || v === undefined) continue;
      st.nonEmpty++;
      if (typeof v === "number") st.numbers++;
      else if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) st.dates++;
      else st.strings++;
      distinct.add(String(v));
      len += String(v).length;
      if (st.samples.length < 8 && !st.samples.includes(String(v))) st.samples.push(String(v));
    }
    st.distinct = distinct.size;
    st.avgLength = st.nonEmpty ? len / st.nonEmpty : 0;
    return st;
  });
}

/** Grand totals of the pivot tables on a summary sheet, with the title above each pivot's "Row Labels" cell. */
function summaryTotals(wb: ParsedWorkbook): { title: string; total: number }[] {
  const out: { title: string; total: number }[] = [];
  for (const grid of Object.values(wb.grids ?? {})) {
    for (let r = 0; r < grid.length; r++) for (let c = 0; c < (grid[r]?.length ?? 0); c++) {
      if (!/^grand total$/i.test(String(grid[r][c] ?? "").trim())) continue;
      // The first filled cell after the label: text there means this pivot lost its value column and the next number belongs to another pivot.
      const total = grid[r].slice(c + 1).find((v) => v !== null && v !== undefined && v !== "");
      if (typeof total !== "number") continue;
      let title: string | null = null;
      for (let up = r - 1; up >= 0; up--) {
        if (/^row labels$/i.test(String(grid[up]?.[c] ?? "").trim())) { const t = grid[up - 1]?.[c]; title = typeof t === "string" ? t : null; break; }
      }
      if (title) out.push({ title, total });
    }
  }
  return out;
}

const STOP = new Set(["old", "report", "summary", "sum", "savings", "aed", "the", "of", "and", "new"]);
const tokens = (s: string) => hk(s).split(" ").filter((t) => t.length >= 3 && !STOP.has(t));
const near = (a: string, b: string) => a === b || (Math.abs(a.length - b.length) <= 1 && (a.includes(b) || b.includes(a) || [...a].filter((ch, i) => b[i] !== ch).length <= 1));
function summaryFor(info: MergeInfo, m: SheetMap): number | null {
  const own = tokens(m.sheet.name);
  const hit = info.summary.find((s) => tokens(s.title).some((t) => own.some((o) => near(o, t))));
  return hit ? hit.total : null;
}

// ---------- secondary sheets ----------

const money = (id: string, label: string): AuxColumn => ({ id, label, type: "number", format: "currency" });
const int = (id: string, label: string): AuxColumn => ({ id, label, type: "number", format: "integer" });

export function savingsAux(wb: ParsedWorkbook): Record<string, AuxSheet> {
  let sheet = wb.sheets.find((s) => s.name === SAVINGS_SHEET);
  if (!sheet || !merged.has(sheet)) sheet = prepareSavingsWorkbook({ ...wb, sheets: wb.sheets.filter((s) => s.name !== SAVINGS_SHEET) }).sheets[0];
  const info = merged.get(sheet);
  if (!info) return {};
  const recon: Record<string, ColumnValue>[] = [];
  const noPivot: string[] = [];
  const tot = { rows: 0, sheet: 0, summary: 0, hasSummary: false, dup: 0, dupSav: 0, counted: 0, countedSav: 0 };
  for (const r of info.results) {
    const summary = summaryFor(info, r.map);
    const notes: string[] = [];
    if (summary !== null && Math.abs(summary - r.sheetSavings) > 0.5) notes.push(summary < r.sheetSavings ? `The SUMMARY pivot shows ${fmt(summary)}: it was not refreshed after ${fmt(r.sheetSavings - summary)} AED of rows were added.` : `The SUMMARY pivot shows ${fmt(summary)}, ${fmt(summary - r.sheetSavings)} AED more than the sheet now holds.`);
    if (summary === null && info.summary.length) notes.push("Its SUMMARY pivot no longer shows a savings total, so there is nothing to compare it with.");
    if (r.dupRows) notes.push(`${fmt(r.dupRows)} rows repeat trucks or containers already on ${[...r.dupOn.entries()].map(([s, k]) => `${s} (${fmt(k)})`).join(" and ")}; left out so nothing is counted twice.`);
    if (r.leftOut) notes.push(`The other ${fmt(r.leftOut)} rows (${fmt(r.leftOutSavings)} AED) are not part of the current savings report and are not counted.`);
    if (r.mismatchRows) notes.push(`On ${fmt(r.mismatchRows)} rows the stated saving is ${fmt(Math.abs(r.mismatchSum))} AED ${r.mismatchSum > 0 ? "lower" : "higher"} in total than old minus new fees; the stated savings are used.`);
    if (r.lateRows) notes.push(`${fmt(r.lateRows)} rows are dated in a later month than their Month column (latest ${new Date(r.lateMax!).toISOString().slice(0, 10).split("-").reverse().join("/")}); they are counted in the month the Month column gives.`);
    if (r.zeroRows) notes.push(`${fmt(r.zeroRows)} rows show no saving (the same fee before and after); they stay in the counts.`);
    if (r.dateFixes) notes.push(`${fmt(r.dateFixes)} dates were corrected (day and month swapped, checked against the Month column, or a mistyped year); each is listed on the Data quality page.`);
    recon.push({ unit: AAFB_UNIT, sheet: r.map.label, rows: r.rows, sheet_savings: r.sheetSavings, summary, duplicates: r.dupRows || null, duplicate_savings: r.dupSavings || null, counted: r.counted, counted_savings: r.countedSavings, note: notes.join(" ") || "Ties out." });
    tot.rows += r.rows; tot.sheet += r.sheetSavings; tot.dup += r.dupRows; tot.dupSav += r.dupSavings; tot.counted += r.counted; tot.countedSav += r.countedSavings;
    if (summary !== null) { tot.summary += summary; tot.hasSummary = true; } else noPivot.push(r.map.label);
  }
  const clearanceSaved = tot.countedSav;
  for (const t of info.freight?.tabs ?? []) {
    recon.push({ unit: AAFB_UNIT, sheet: t.sheet, rows: t.rows, sheet_savings: t.saving, summary: null, duplicates: null, duplicate_savings: null, counted: t.counted, counted_savings: t.countedSaving, note: t.note });
    tot.counted += t.counted; tot.countedSav += t.countedSaving;
  }
  if (info.results.length || info.freight) recon.push({ unit: AAFB_UNIT, sheet: "All Al Ain Food sheets", rows: null, sheet_savings: null, summary: tot.hasSummary ? tot.summary : null, duplicates: tot.dup || null, duplicate_savings: tot.dupSav || null, counted: tot.counted, counted_savings: tot.countedSav, note: tot.hasSummary && !noPivot.length ? `Adding up the SUMMARY pivots gives ${fmt(tot.summary)}; the dashboard counts ${fmt(clearanceSaved)} for those clearance sheets.` : "" });

  // BMB: the export sheet against the recomputed savings, and the sheets that hold costs but no savings.
  if (info.bmb) {
    const b = info.bmb;
    const usdFmt = (x: number) => `${fmt(x)} USD`;
    const notes = [
      `Savings are in USD on the sheet (approved freight budget minus total spent, on each BL's first container); shown here in AED at the sheet's own rate of ${SHEET_RATE}.`,
      `The sheet adds up to ${usdFmt(b.sheetSaving)}; recomputed from the invoices it is ${usdFmt(b.counted)}. Every difference is listed on the Data quality page.`,
      `${b.byStatus["Invoiced"].containers} containers are invoiced (${usdFmt(b.byStatus["Invoiced"].saving)}); ${b.byStatus["Agreed rate, not invoiced yet"].containers} have an agreed rate but no invoice yet (${usdFmt(b.byStatus["Agreed rate, not invoiced yet"].saving)}); ${b.byStatus["No cost recorded yet"].containers} have no cost recorded and count no saving.`,
      ...b.notes,
    ];
    if (info.template) notes.splice(0, 2, `The BMB template: one row per BL, budget, spend and saving in USD, shown here in AED at ${SHEET_RATE}. Every figure is worked out again from the typed cells; ${usdFmt(b.counted)} counted.`);
    recon.push({ unit: BMB_UNIT, sheet: b.sheetName, rows: b.containers, sheet_savings: Math.round(b.sheetSaving * SHEET_RATE), summary: null, duplicates: null, duplicate_savings: null, counted: b.containers, counted_savings: Math.round(b.counted * SHEET_RATE), note: notes.join(" ") });
    if (info.template) {
      const imp = info.imports.reduce((a, m) => a + ((m.before ?? 0) - (m.after ?? 0)), 0);
      recon.push({ unit: BMB_UNIT, sheet: "Import", rows: info.imports.length, sheet_savings: Math.round(imp), summary: null, duplicates: null, duplicate_savings: null, counted: info.imports.length, counted_savings: Math.round(imp), note: info.imports.length ? "Import savings, before against after in AED (old vs new cost, or quoted vs paid)." : "No import savings typed yet." });
    }
    recon.push(...info.others);
  }
  if (info.alfoah) recon.push(alFoahRecon(info.alfoah));
  recon.push(...otherRecon(info.other));
  if (info.rate) recon.push(rateRecon(info.rate));
  const feeRows = (streams?: string[]) => {
    const out: Record<string, ColumnValue>[] = [];
    for (const s of STREAM_ORDER.concat([...info.fees.keys()].filter((k) => !STREAM_ORDER.includes(k)))) {
      if (streams && !streams.includes(s)) continue;
      const byComp = info.fees.get(s);
      if (!byComp) continue;
      const comps = [...byComp.entries()].sort((a, b) => (b[1].old - b[1].new) - (a[1].old - a[1].new));
      for (const [comp, e] of comps) out.push({ unit: AAFB_UNIT, stream: s, component: comp, before: e.old, after: e.new, difference: e.old - e.new, cut: e.old ? (e.old - e.new) / e.old : null, lines: e.lines });
    }
    return out;
  };
  const feeColumns: AuxColumn[] = [
    { id: "stream", label: "Stream", type: "string" }, { id: "component", label: "Fee line", type: "string" },
    money("before", "Before (AED)"), money("after", "After (AED)"), money("difference", "Difference (AED)"),
    { id: "cut", label: "Cut", type: "number", format: "percent" }, int("lines", "Lines"),
  ];
  const countedOf = (k: Kind) => info.results.filter((r) => r.map.kind === k).reduce((a, r) => a + r.countedSavings, 0);
  const match = info.freight ? claimMatch(info.freight, { sea: countedOf("sea"), spare: countedOf("spare"), road: countedOf("road") }, AAFB_UNIT) : null;
  return {
    ...(match ? { savings_sheet: { id: "savings_sheet", label: "The savings sheet against the dashboard", columns: [
      { id: "line", label: "Line on the savings sheet", type: "string" }, int("original", "Original"), int("paid", "Net paid"), int("claimed", "Savings sheet"),
      int("counted", "Dashboard"), int("diff", "Difference"), { id: "match", label: "Check", type: "string" }, { id: "note", label: "Proof", type: "string", wrap: true },
    ] as AuxColumn[], rows: match } } : {}),
    ...(info.rate ? rateAux(info.rate) : {}),
    ...(info.bmb?.blList ? { bmb_input: inputAux(info.bmb.blList, info.imports) } : {}),
    reconciliation: {
      id: "reconciliation", label: "How the numbers tie to the workbook",
      columns: [
        { id: "unit", label: "Unit", type: "string" }, { id: "sheet", label: "Sheet", type: "string" }, int("rows", "Rows"), int("sheet_savings", "On the sheet"),
        int("summary", "Its summary"), int("duplicates", "Repeated rows"), int("duplicate_savings", "Repeated"),
        int("counted", "Rows counted"), int("counted_savings", "Counted"), { id: "note", label: "Note", type: "string", wrap: true },
      ],
      rows: recon,
    },
    fee_lines: { id: "fee_lines", label: "Fee lines before and after", columns: feeColumns, rows: feeRows() },
    fee_lines_sea: { id: "fee_lines_sea", label: "Sea fee lines", columns: feeColumns.filter((c) => c.id !== "stream"), rows: feeRows([STREAMS.sea]) },
    fee_lines_other: { id: "fee_lines_other", label: "Spare parts fee lines", columns: feeColumns, rows: feeRows([STREAMS.spare]) },
  };
}

// ---------- schema ----------

export function matchesSavings(headers: string[]): boolean {
  return [H.stream, H.savings, H.change, H.line].every((h) => headers.includes(h));
}

type Spec = Omit<Field, "source" | "label"> & { label?: string };
const SPEC: Record<string, Spec> = {
  [H.line]: { id: "line", type: "string", role: "id" },
  [H.stream]: { id: "stream", type: "string", role: "dimension", order: STREAM_ORDER },
  [H.source]: { id: "source_sheet", type: "string", role: "dimension", hidden: true },
  [H.sheetRow]: { id: "sheet_row", type: "string", role: "text", hidden: true },
  [H.date]: { id: "date", type: "date", role: "date", format: "date" },
  [H.month]: { id: "month", type: "date", role: "date", format: "date", hidden: true },
  [H.bu]: { id: "bu", label: "Business unit", type: "string", role: "dimension", hidden: true },
  [H.direction]: { id: "direction", label: "Import or export", type: "string", role: "dimension", order: ["Import", "Export", "Re-export"] },
  [H.port]: { id: "port", type: "string", role: "dimension" },
  [H.route]: { id: "route", type: "string", role: "text" },
  [H.country]: { id: "country", type: "string", role: "dimension" },
  [H.partner]: { id: "partner", type: "string", role: "dimension" },
  [H.commodity]: { id: "commodity", type: "string", role: "dimension" },
  [H.reference]: { id: "reference", type: "string", role: "text" },
  [H.unit]: { id: "unit_ref", type: "string", role: "text" },
  [H.boe]: { id: "boe", label: "BOE (declaration)", type: "string", role: "text" },
  [H.prev]: { id: "prev_agent", type: "string", role: "dimension" },
  [H.cur]: { id: "cur_agent", type: "string", role: "dimension" },
  [H.change]: { id: "agent_change", label: "Change", type: "string", role: "dimension" },
  [H.initiative]: { id: "initiative", label: "What changed", type: "string", role: "dimension" },
  [H.description]: { id: "description", type: "string", role: "text", hidden: true },
  [H.oldFee]: { id: "old_fee", type: "number", role: "measure", semantic: "amount", format: "currency", currency: CURRENCY, aggregate: "sum" },
  [H.newFee]: { id: "new_fee", type: "number", role: "measure", semantic: "amount", format: "currency", currency: CURRENCY, aggregate: "sum" },
  [H.savings]: { id: "savings", type: "number", role: "measure", semantic: "amount", format: "currency", currency: CURRENCY, aggregate: "sum" },
  [H.feeChange]: { id: "fee_change", label: "Fee before → after (AED)", type: "string", role: "dimension" },
  [H.units]: { id: "units", label: "Trucks or containers", type: "number", role: "measure", format: "integer", aggregate: "sum" },
  [H.exclude]: { id: "exclude_reason", type: "string", role: "text", hidden: true },
  [H.notes]: { id: "notes", type: "string", role: "text", hidden: true },
  [H.team]: { id: "team", label: "Business unit", type: "string", role: "dimension", order: UNIT_ORDER },
  [H.status]: { id: "cost_status", label: "Cost status", type: "string", role: "dimension", order: ["Invoiced", "Agreed rate, not invoiced yet", "No cost recorded yet", "Truck by truck", "BL by BL", "No supporting rows in the workbook", TREATMENT.counted, TREATMENT.repeat, TREATMENT.elsewhere, TREATMENT.forecast, RATE_STATUS] },
  [H.budgetUsd]: { id: "budget_usd", label: "Budget (USD)", type: "number", role: "measure", format: "currency", currency: "USD", noAnomalies: true, aggregate: "sum" },
  [H.spentUsd]: { id: "spent_usd", label: "Spent (USD)", type: "number", role: "measure", format: "currency", currency: "USD", noAnomalies: true, aggregate: "sum" },
  [H.savingsUsd]: { id: "savings_usd", label: "Savings (USD)", type: "number", role: "measure", format: "currency", currency: "USD", noAnomalies: true, aggregate: "sum" },
  [H.blContainers]: { id: "bl_containers", label: "Containers on the BL", type: "number", role: "measure", format: "integer", aggregate: "max", hidden: true, noAnomalies: true },
  [H.booking]: { id: "booking", type: "string", role: "text" },
  [H.incoterms]: { id: "incoterms", type: "string", role: "dimension" },
  [H.vessel]: { id: "vessel", type: "string", role: "text" },
  [H.pod]: { id: "pod", type: "string", role: "dimension" },
  [H.ctype]: { id: "container_type", type: "string", role: "dimension" },
  [H.loading]: { id: "loading_date", type: "date", role: "date", format: "date" },
  [H.ets]: { id: "ets", type: "date", role: "date", format: "date" },
  [H.eta]: { id: "eta", type: "date", role: "date", format: "date" },
  [H.etaRevised]: { id: "eta_revised", type: "date", role: "date", format: "date" },
  [H.delay]: { id: "delay_days", type: "number", role: "measure", format: "integer", aggregate: "max", noAnomalies: true },
  [H.shipStatus]: { id: "ship_status", type: "string", role: "dimension", order: ["Planned", "At origin port", "In transit", "Delivered", "Arrived", "Returned", "On the way", "Not loaded yet", "In customs", "Pending"] },
  [H.costCarrier]: { id: "cost_carrier", label: "Carrier cost (AED)", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "sum", noAnomalies: true },
  [H.costTransport]: { id: "cost_transport", label: "Transport cost (AED)", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "sum", noAnomalies: true },
  [H.costClearance]: { id: "cost_clearance", label: "Clearance cost (AED)", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "sum", noAnomalies: true },
  [H.costDocs]: { id: "cost_docs", label: "Documentation (AED)", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "sum", noAnomalies: true },
  [H.costExtra]: { id: "cost_extra", label: "Additional charges (AED)", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "sum", noAnomalies: true },
  [H.sales]: { id: "sales_person", type: "string", role: "dimension" },
  [H.fpol]: { id: "fpol", type: "string", role: "dimension" },
  [H.lane]: { id: "lane", type: "string", role: "dimension" },
  [H.weightT]: { id: "weight_t", label: "Tonnage (t)", type: "number", role: "measure", format: "decimal", aggregate: "sum", noAnomalies: true },
  [H.transit]: { id: "transit_days", label: "Transit (days)", type: "number", role: "measure", format: "decimal", aggregate: "avg", noAnomalies: true },
  [H.planned]: { id: "planned_days", label: "Planned transit (days)", type: "number", role: "measure", format: "decimal", aggregate: "avg", noAnomalies: true },
  [H.late]: { id: "late", label: "Arrived late", type: "number", role: "measure", format: "integer", aggregate: "sum", noAnomalies: true },
  [H.onTime]: { id: "on_time", label: "On time", type: "number", role: "measure", format: "percent", aggregate: "avg", noAnomalies: true },
  [H.marginPer]: { id: "margin_per", label: "Margin per container (AED)", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "avg", noAnomalies: true, hidden: true },
  [H.mode]: { id: "mode", type: "string", role: "dimension", order: ["Sea", "Road"] },
  [H.shipUnits]: { id: "ship_units", type: "number", role: "measure", format: "integer", aggregate: "sum", noAnomalies: true, hidden: true },
  [H.portCharges]: { id: "port_charges", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "sum", noAnomalies: true, hidden: true },
  [H.typed]: { id: "typed_amount", type: "number", role: "measure", format: "currency", currency: "AED", aggregate: "sum", noAnomalies: true, hidden: true },
  [H.shipLine]: { id: "ship_line", type: "string", role: "dimension", hidden: true },
  [H.costType]: { id: "cost_type", type: "string", role: "dimension", hidden: true },
};

export function savingsSchema(inferred: SchemaMap, sheet?: ParsedSheet): SchemaMap {
  const fields: Field[] = HEADERS.map((h) => {
    const { label, ...spec } = SPEC[h];
    const f: Field = { ...spec, label: label ?? h, source: h };
    if (sheet && (f.id === "partner" || f.id === "commodity")) {
      const vm = buildValueMap(sheet.rows.map((r) => r.cells[h]));
      if (vm) f.valueMap = vm;
    }
    return f;
  });
  fields.push({ id: "month_label", label: "Month", source: null, type: "string", role: "dimension", semantic: "period", derived: { kind: "monthLabel", from: "month" } });
  fields.push({ id: "latest", label: "Latest month", source: null, type: "string", role: "dimension", order: ["Latest month", "Earlier"], hidden: true, derived: { kind: "latestPeriod", from: "month", unit: "month", per: "team", notFuture: true } });
  // Where a container is today, read from its dates (the typed status is often behind): Not sailed yet / At sea / Arrived.
  fields.push({ id: "days_to_sail", label: "Days to sailing", source: null, type: "number", role: "measure", format: "integer", hidden: true, noAnomalies: true, derived: { kind: "daysUntil", from: "ets" } });
  fields.push({ id: "days_to_arrive", label: "Days to arrival", source: null, type: "number", role: "measure", format: "integer", hidden: true, noAnomalies: true, derived: { kind: "daysUntil", from: "eta_revised" } });
  fields.push({ id: "where_now", label: "Where it is now (by dates)", source: null, type: "string", role: "dimension", order: [...WHERE_NOW], derived: { kind: "case", cases: [
    { when: { field: "stream", op: "nin", value: [STREAMS.alfoah, STREAMS.bmb, STREAMS.bmbImport] }, value: null as unknown as string },
    { when: { field: "days_to_arrive", op: "lte", value: 0 }, value: "Arrived" },
    { when: { field: "days_to_sail", op: "lte", value: 0 }, value: "At sea" },
    { when: { field: "ets", op: "notNull" }, value: "Not sailed yet" },
  ], fallback: null } });
  // Al Foah words for the shared columns, so its shipment tables read "Containers", "Margin", "Shipping line", "Customer".
  const alf = (from: string) => ({ kind: "case" as const, cases: [{ when: { field: "stream", op: "in" as const, value: [STREAMS.alfoah, STREAMS.bmb] }, from }], fallback: null });
  fields.push({ id: "containers", label: "Containers", source: null, type: "number", role: "measure", format: "integer", aggregate: "sum", hidden: true, noAnomalies: true, derived: alf("units") });
  fields.push({ id: "margin_aed", label: "Margin (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, aggregate: "sum", hidden: true, noAnomalies: true, derived: alf("savings") });
  fields.push({ id: "cost_per_t", label: "Cost per ton (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, hidden: true, noAnomalies: true, derived: { kind: "ratio", num: "new_fee", den: "weight_t" } });
  // Plain words for the two sides of Al Foah's margin, and for the freight page's trucks and proof.
  fields.push({ id: "freight_paid", label: "Freight paid (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, aggregate: "sum", hidden: true, noAnomalies: true, derived: alf("new_fee") });
  fields.push({ id: "price_sales", label: "Price given to sales (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, aggregate: "sum", hidden: true, noAnomalies: true, derived: alf("old_fee") });
  const fr = (from: string) => ({ kind: "case" as const, cases: [{ when: { field: "stream", op: "in" as const, value: [STREAMS.waiver, STREAMS.resilience] }, from }], fallback: null });
  fields.push({ id: "proof", label: "Proof", source: null, type: "string", role: "dimension", hidden: true, derived: fr("cost_status") });
  fields.push({ id: "whereabouts", label: "Status as typed", source: null, type: "string", role: "text", hidden: true, derived: fr("description") });
  fields.push({ id: "original_value", label: "Original value (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, aggregate: "sum", hidden: true, noAnomalies: true, derived: fr("old_fee") });
  fields.push({ id: "net_paid", label: "Net paid (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, aggregate: "sum", hidden: true, noAnomalies: true, derived: fr("new_fee") });
  fields.push({ id: "carrier", label: "Shipping line", source: null, type: "string", role: "dimension", hidden: true, derived: alf("cur_agent") });
  fields.push({ id: "customer", label: "Customer", source: null, type: "string", role: "dimension", hidden: true, derived: alf("partner") });
  fields.push({ id: "delay_avg", label: "Average delay (days)", source: null, type: "number", role: "measure", format: "decimal", aggregate: "avg", hidden: true, noAnomalies: true, derived: alf("delay_days") });
  fields.push({ id: "delay_max", label: "Longest delay (days)", source: null, type: "number", role: "measure", format: "integer", aggregate: "max", hidden: true, noAnomalies: true, derived: alf("delay_days") });
  // Al Ain Food shipments: one per row, transit as average, fastest and slowest, and where each one is today.
  const trk = (from: string) => ({ kind: "case" as const, cases: [{ when: { field: "stream", op: "eq" as const, value: STREAMS.track }, from }], fallback: null });
  fields.push({ id: "shipments", label: "Shipments", source: null, type: "number", role: "measure", format: "integer", aggregate: "sum", hidden: true, noAnomalies: true, derived: { kind: "case", cases: [{ when: { field: "stream", op: "eq", value: STREAMS.track }, value: 1 }], fallback: null } });
  fields.push({ id: "tt_avg", label: "Average transit (days)", source: null, type: "number", role: "measure", format: "integer", aggregate: "avg", hidden: true, noAnomalies: true, derived: trk("transit_days") });
  fields.push({ id: "tt_min", label: "Fastest (days)", source: null, type: "number", role: "measure", format: "integer", aggregate: "min", hidden: true, noAnomalies: true, derived: trk("transit_days") });
  fields.push({ id: "tt_max", label: "Slowest (days)", source: null, type: "number", role: "measure", format: "integer", aggregate: "max", hidden: true, noAnomalies: true, derived: trk("transit_days") });
  fields.push({ id: "days_late", label: "Days late", source: null, type: "number", role: "measure", format: "integer", aggregate: "max", hidden: true, noAnomalies: true, derived: { kind: "ageDays", from: "eta_revised" } });
  fields.push({ id: "charge_per", label: "Port charges per container (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, hidden: true, noAnomalies: true, derived: { kind: "ratio", num: "port_charges", den: "ship_units" } });
  fields.push({ id: "ship_stage", label: "Where it is now", source: null, type: "string", role: "dimension", hidden: true, order: ["On the way", "ETA passed, still pending", "In customs", "Delivered"], derived: { kind: "case", cases: [
    { when: { field: "stream", op: "neq", value: STREAMS.track }, value: null as unknown as string },
    { when: { field: "ship_status", op: "in", value: ["Delivered", "In customs"] }, from: "ship_status" },
    { when: { field: "days_to_arrive", op: "lt", value: 0 }, value: "ETA passed, still pending" },
  ], fallback: "On the way" } });
  // Transit by quarter: the quarter a shipment sailed in, and its transit as a count, fastest and slowest.
  const hasTt = { field: "transit_days", op: "notNull" as const };
  const tt = (extra?: FilterExpr) => ({ kind: "case" as const, cases: [{ when: extra ? { and: [hasTt, extra] } : hasTt, from: "transit_days" }], fallback: null });
  const one = (extra?: FilterExpr) => ({ kind: "case" as const, cases: [{ when: extra ? { and: [hasTt, extra] } : hasTt, value: 1 as unknown as string }], fallback: null });
  const SEA_MODE: FilterExpr = { field: "mode", op: "eq", value: "Sea" }, ROAD_MODE: FilterExpr = { field: "mode", op: "eq", value: "Road" };
  const days = { source: null, type: "number" as const, role: "measure" as const, format: "decimal" as const, hidden: true, noAnomalies: true };
  fields.push({ id: "quarter", label: "Quarter sailed", source: null, type: "string", role: "dimension", derived: { kind: "quarterLabel", from: "ets" } });
  fields.push({ ...days, id: "tr_n", label: "With transit dates", format: "integer", aggregate: "sum", derived: one() });
  fields.push({ ...days, id: "tr_avg", label: "Average transit", format: "days", aggregate: "avg", derived: tt() });
  fields.push({ ...days, id: "tr_fast", label: "Fastest", format: "days", aggregate: "min", derived: tt() });
  fields.push({ ...days, id: "tr_slow", label: "Slowest", format: "days", aggregate: "max", derived: tt() });
  fields.push({ ...days, id: "sea_n", label: "Sea shipments", format: "integer", aggregate: "sum", derived: one(SEA_MODE) });
  fields.push({ ...days, id: "sea_tt", label: "Sea transit", format: "days", aggregate: "avg", derived: tt(SEA_MODE) });
  fields.push({ ...days, id: "road_n", label: "Road shipments", format: "integer", aggregate: "sum", derived: one(ROAD_MODE) });
  fields.push({ ...days, id: "road_tt", label: "Road transit", format: "days", aggregate: "avg", derived: tt(ROAD_MODE) });
  // Al Foah: days a container waits between loading and sailing. A sailing date typed before the loading date gives no figure.
  fields.push({ ...days, id: "wait_raw", label: "Loading to sailing, as dated", format: "integer", derived: { kind: "diffDays", from: "loading_date", to: "ets" } });
  const waited = { kind: "case" as const, cases: [{ when: { and: [{ field: "stream", op: "eq" as const, value: STREAMS.alfoah }, { field: "wait_raw", op: "gte" as const, value: 0 }] }, from: "wait_raw" }], fallback: null };
  fields.push({ ...days, id: "wait_days", label: "Loading to sailing", format: "days", aggregate: "avg", derived: waited });
  fields.push({ ...days, id: "wait_max", label: "Longest wait", format: "days", aggregate: "max", derived: waited });
  fields.push({ id: "line_country", label: "Shipping line and country", source: null, type: "string", role: "dimension", hidden: true, derived: { kind: "join", fields: ["carrier", "country"], sep: " · " } });
  // The typed status says less than the dates do (Planned or In transit for a container whose arrival date has passed).
  fields.push({ id: "saving_per", label: "Saving per container (AED)", source: null, type: "number", role: "measure", format: "currency", currency: CURRENCY, aggregate: "avg", hidden: true, noAnomalies: true, derived: { kind: "case", cases: [{ when: { field: "stream", op: "eq", value: STREAMS.bmb }, from: "savings" }], fallback: null } });
  fields.push({ id: "status_behind", label: "Typed status behind the dates", source: null, type: "string", role: "dimension", derived: { kind: "case", cases: [
    { when: { and: [{ field: "stream", op: "eq", value: STREAMS.bmb }, { field: "where_now", op: "eq", value: "Arrived" }, { field: "ship_status", op: "isNull" }] }, value: "Past its ETA, actual arrival not typed" },
    { when: { and: [{ field: "stream", op: "eq", value: STREAMS.alfoah }, { field: "where_now", op: "eq", value: "Arrived" }, { or: [{ field: "ship_status", op: "in", value: ["Planned", "At origin port", "In transit"] }, { field: "ship_status", op: "isNull" }] }] }, value: "Arrived by its dates, status not updated" },
    { when: { and: [{ field: "stream", op: "eq", value: STREAMS.alfoah }, { field: "where_now", op: "eq", value: "At sea" }, { or: [{ field: "ship_status", op: "in", value: ["Planned", "At origin port"] }, { field: "ship_status", op: "isNull" }] }] }, value: "Sailed by its dates, status not updated" },
  ], fallback: null } });
  return { ...inferred, sheet: SAVINGS_SHEET, fields, idField: "line", primaryDate: "date", excludeField: "exclude_reason", noteField: "notes" };
}

// ---------- layout ----------

const ROAD: FilterExpr = { field: "stream", op: "eq", value: STREAMS.road };
const SEA: FilterExpr = { field: "stream", op: "eq", value: STREAMS.sea };
const sav = (filter?: FilterExpr): MetricSpec => ({ agg: "sum", field: "savings", format: "currency", currency: CURRENCY, decimals: 2, ...(filter ? { filter } : {}) });
const fee = (field: "old_fee" | "new_fee", filter?: FilterExpr): MetricSpec => ({ agg: "sum", field, format: "currency", currency: CURRENCY, decimals: 2, ...(filter ? { filter } : {}) });
const avg = (field: string, filter?: FilterExpr): MetricSpec => ({ agg: "avg", field, format: "currency", currency: CURRENCY, ...(filter ? { filter } : {}) });
const cnt = (filter?: FilterExpr): MetricSpec => ({ agg: "count", format: "integer", ...(filter ? { filter } : {}) });
const cut = (filter?: FilterExpr): MetricSpec => ({ agg: "ratio", field: "savings", over: "old_fee", format: "percent", ...(filter ? { filter } : {}) });
const units = (filter?: FilterExpr): MetricSpec => ({ agg: "sum", field: "units", format: "integer", ...(filter ? { filter } : {}) });
const perUnit = (field: "old_fee" | "new_fee", filter?: FilterExpr): MetricSpec => ({ agg: "ratio", field, over: "units", format: "currency", currency: CURRENCY, ...(filter ? { filter } : {}) });
const and = (...f: FilterExpr[]): FilterExpr => ({ and: f });
/** Lines that carry a saving (the shipment list does not). */
const SAVED: FilterExpr = { field: "savings", op: "notNull" };

type Grid = { i: string; x: number; y: number; w: number; h: number; minH?: number }[];
/** Opens `h` rows at `y` and puts `items` there; everything from `y` down moves. */
const withRow = (grid: Grid, y: number, h: number, items: { i: string; x: number; w: number }[]): Grid => [...grid.map((g) => (g.y >= y ? { ...g, y: g.y + h } : g)), ...items.map((it) => ({ ...it, y, h }))].sort((a, b) => a.y - b.y || a.x - b.x);
/** Days, shown whole ("66d"). */
const inDays = (field: string, filter?: FilterExpr, agg: "avg" | "max" = "avg"): MetricSpec => ({ agg, field, format: "days", ...(filter ? { filter } : {}) });
const HAS_TT: FilterExpr = { field: "transit_days", op: "notNull" };
const Q_RULE = "Each one counts in the quarter it sailed";
/** Average transit per quarter of sailing: one column per quarter. */
const quarterBar = (id: string, filter: FilterExpr, title = "Average transit by quarter", subtitle = "Days from sailing to arrival"): Widget => ({ id, type: "bar", title, subtitle, dimension: "quarter", metric: inDays("transit_days", filter), filter: and(filter, HAS_TT), sort: "date", colorBy: "single", orientation: "vertical", share: false });
/** Average transit of every country in every quarter: countries down, quarters across, busiest country first. */
const quarterCountries = (id: string, filter: FilterExpr, title = "Transit by country, quarter by quarter", subtitle = "Average days from sailing to arrival. Darker = longer. A dot = nothing sailed there that quarter"): Widget => ({ id, type: "heatmap", title, subtitle, rowDim: "country", colDim: "quarter", metric: inDays("transit_days"), filter: and(filter, HAS_TT) });
/** The counts behind the quarters: how many, the average, the fastest and the slowest. */
const quarterTable = (id: string, filter: FilterExpr, word: string, extra: Record<string, string> = {}): Widget => ({ type: "table", id, title: "Quarter by quarter", subtitle: `Days from sailing to arrival. ${Q_RULE}`, bare: true, labels: { quarter: "Quarter", tr_n: word, tr_avg: Object.keys(extra).length ? "Average transit" : "Average", tr_fast: "Fastest", tr_slow: "Slowest", ...extra }, filter: and(filter, HAS_TT), groupBy: "quarter", columns: ["quarter", "tr_n", ...Object.keys(extra), "tr_avg", "tr_fast", "tr_slow"], sort: { field: "quarter", dir: "asc" }, rowLabel: "quarters", pageSize: 12 });
/** Short headings for the freight tables: the subtitle says the amounts are in AED. */
const FRT_LABELS = { unit_ref: "Truck / trailer", partner: "Shipper", route: "Route", loading_date: "Loading", ship_status: "Stage", whereabouts: "Status typed", original_value: "Original", net_paid: "Net paid", savings: "Saved", units: "Trucks", reference: "BL", initiative: "Programme" };
const page = (id: string, title: string, widgets: Widget[], grid: Grid) => ({ id, title, widgets, grid });

export function savingsLayout(): Layout {
  const regCols = (extra: string[]) => ["line", "date", ...extra, "old_fee", "new_fee", "savings"];
  const SPARE: FilterExpr = { field: "stream", op: "eq", value: STREAMS.spare };
  const BMBX: FilterExpr = { field: "stream", op: "eq", value: STREAMS.bmb };
  const LATEST: FilterExpr = { field: "latest", op: "eq", value: "Latest month" };
  const IMPORT: FilterExpr = { field: "direction", op: "eq", value: "Import" };
  const EXPORT: FilterExpr = { field: "direction", op: "in", value: ["Export", "Re-export"] };
  const AAFB: FilterExpr = { field: "team", op: "eq", value: AAFB_UNIT };
  const BMB: FilterExpr = { field: "team", op: "eq", value: BMB_UNIT };
  const BMBI: FilterExpr = { field: "stream", op: "eq", value: STREAMS.bmbImport };
  const ALF: FilterExpr = { field: "stream", op: "eq", value: STREAMS.alfoah };
  const ALFU: FilterExpr = { field: "team", op: "eq", value: ALFOAH_UNIT };
  const ALF_LOSS: FilterExpr = { and: [ALF, { field: "savings", op: "lt", value: 0 }] };
  const money = (field: string, filter?: FilterExpr): MetricSpec => ({ agg: "sum", field, format: "currency", currency: CURRENCY, ...(filter ? { filter } : {}) });
  const share = (field: string): MetricSpec => ({ agg: "ratio", field, over: "new_fee", format: "percent", filter: ALF });
  const BMB_INV: FilterExpr = { and: [BMBX, { field: "cost_status", op: "eq", value: "Invoiced" }] };
  const BMB_AGREED: FilterExpr = { and: [BMBX, { field: "cost_status", op: "eq", value: "Agreed rate, not invoiced yet" }] };
  const BMB_COSTED: FilterExpr = { and: [BMBX, { field: "cost_status", op: "neq", value: "No cost recorded yet" }] };
  const usdSum = (field: string, filter?: FilterExpr): MetricSpec => ({ agg: "sum", field, format: "currency", currency: "USD", ...(filter ? { filter } : {}) });
  const WAIV: FilterExpr = { field: "stream", op: "eq", value: STREAMS.waiver };
  const RESI: FilterExpr = { field: "stream", op: "eq", value: STREAMS.resilience };
  const OTHER: FilterExpr = { field: "stream", op: "eq", value: STREAMS.other };
  const FORECAST: FilterExpr = { field: "cost_status", op: "eq", value: TREATMENT.forecast };
  const typed = (filter: FilterExpr): MetricSpec => ({ agg: "sum", field: "typed_amount", format: "currency", currency: CURRENCY, decimals: 2, filter });
  // One-off savings of a unit: a card per saving, and every line of the sheet with how it is treated.
  const otherPage = (id: string, unit: string, palette: string[]) => {
    const U = and(OTHER, { field: "team", op: "eq", value: unit }), COUNTED = and(U, SAVED);
    const REPEAT: FilterExpr = { field: "cost_status", op: "in", value: [TREATMENT.repeat, TREATMENT.elsewhere] };
    const L = { initiative: "Saving", description: "How it was saved", typed_amount: "On the sheet", savings: "Counted", cost_status: "Treatment" };
    return { ...page(id, "Other savings", [
      { id: `${id}_hero`, type: "hero", title: `${unit} other savings`, metric: sav(U), caption: "AED of one-off savings", aside: { metric: cnt(COUNTED), label: "savings" },
        tiles: [{ label: "Largest saving", metric: { agg: "max", field: "savings", format: "currency", currency: CURRENCY, filter: COUNTED } }, { label: "Forecast, not in the total", metric: typed(and(U, FORECAST)) }] },
      { id: `${id}_bar`, type: "bar", title: "Where it comes from", subtitle: "AED by saving", dimension: "initiative", metric: sav(U), filter: COUNTED, sort: "value", colorBy: "single", orientation: "horizontal" },
      { id: `${id}_cards`, type: "cards", title: "Each saving", hideEmpty: true, minWidth: 320, each: { field: "initiative", filter: COUNTED, metric: sav(), noteField: "description", colors: palette }, items: [
        { label: "Truck clearance fee", metric: typed(and(U, REPEAT)), note: { field: "description", filter: and(U, REPEAT) }, muted: "Counted under BMB", onClick: REPEAT, color: "#64748b" },
        { label: "Forecast", metric: typed(and(U, FORECAST)), note: { field: "initiative", filter: and(U, FORECAST) }, muted: "Not saved yet", onClick: FORECAST, color: "#d97706" },
      ] },
      { type: "table", id: `${id}_lines`, title: "Every line on the sheet", subtitle: "AED, as typed; only the counted lines are in the total", bare: true, labels: L, filter: U, columns: ["initiative", "description", "typed_amount", "savings", "cost_status"], sort: { field: "typed_amount", dir: "desc" }, statusField: "cost_status", rowLabel: "lines", pageSize: 30 },
    ], [
      { i: `${id}_hero`, x: 0, y: 0, w: 5, h: 5 }, { i: `${id}_bar`, x: 5, y: 0, w: 7, h: 5 },
      { i: `${id}_cards`, x: 0, y: 5, w: 12, h: 6 },
      { i: `${id}_lines`, x: 0, y: 11, w: 12, h: 8 },
    ]), unit, when: U };
  };
  const GM: FilterExpr = { field: "stream", op: "eq", value: STREAMS.portRate };
  const GMU: FilterExpr = { field: "team", op: "eq", value: GRAND_MILLS_UNIT };
  // Every line carries the number of shipments, so it is read once, not summed.
  const GM_SHIP: MetricSpec = { agg: "max", field: "ship_units", format: "integer", filter: GM };
  const grandMills = { ...page("gm_port", "Port clearance", [
    { id: "gm_hero", type: "hero", title: "Grand Mills clearance savings", metric: { ...sav(GM), decimals: 2 }, caption: "AED saved by clearing at Khalifa Port instead of Khor Fakkan", aside: { metric: GM_SHIP, label: "shipments" }, progress: { metric: cut(GM), label: "of the old cost cut" },
      tiles: [{ label: "Cost through Khor Fakkan", metric: fee("old_fee", GM) }, { label: "Cost through Khalifa Port", metric: fee("new_fee", GM) }] },
    { id: "gm_bar", type: "bar", title: "Where it comes from", subtitle: "AED by cost; a cost that went up shows as a minus", dimension: "initiative", metric: sav(GM), filter: GM, sort: "value", colorBy: "single", orientation: "horizontal", share: false },
    { id: "gm_per", type: "kpi", title: "Saved per shipment", metric: typed(GM), good: "up", secondary: { metric: GM_SHIP, label: "shipments" } },
    { id: "gm_units", type: "kpi", title: "Containers cleared", metric: units(GM), good: "none", secondary: { metric: { agg: "ratio", field: "savings", over: "units", format: "currency", currency: CURRENCY, filter: GM }, label: "saved per container" } },
    { id: "gm_cut", type: "kpi", title: "Cost cut", metric: cut(GM), good: "up", secondary: { metric: fee("new_fee", GM), label: "paid now" } },
    { id: "gm_rates", type: "auxTable", title: "Cost of one shipment", subtitle: "AED, the old port against the new one", sheet: "port_rates", columns: ["item", "basis", "before", "after", "saved", "total"], rowLabel: "lines", pageSize: 10 },
    { id: "gm_types", type: "auxTable", title: "What was shipped", subtitle: "The saving covers the full containers (FCL)", sheet: "port_shipments", columns: ["type", "shipments", "counted"], statusField: "counted", rowLabel: "types", pageSize: 10 },
    { id: "gm_note", type: "text", title: "How this is worked out", body: "A standard cost for one shipment, times the number of shipments. There is no shipment list yet, so there are no months, suppliers or transit times.\n\nWhy it is cheaper: quick customs duty exemption, a short delivery distance and clearing in-house. The cost of the in-house team is not deducted." },
  ], [
    { i: "gm_hero", x: 0, y: 0, w: 5, h: 6 }, { i: "gm_bar", x: 5, y: 0, w: 7, h: 6 },
    { i: "gm_per", x: 0, y: 6, w: 4, h: 3 }, { i: "gm_units", x: 4, y: 6, w: 4, h: 3 }, { i: "gm_cut", x: 8, y: 6, w: 4, h: 3 },
    { i: "gm_rates", x: 0, y: 9, w: 12, h: 6 },
    { i: "gm_types", x: 0, y: 15, w: 7, h: 5 }, { i: "gm_note", x: 7, y: 15, w: 5, h: 5 },
  ]), unit: GRAND_MILLS_UNIT };
  const overview = page("overview", "Overview", [
    { id: "hero", type: "hero", title: "Total savings", metric: { ...sav(), decimals: 2 }, caption: "AED saved on logistics costs", aside: { metric: units(), label: "trucks and containers" }, progress: { metric: cut(), label: "of the old cost cut" }, trend: { dateField: "month", unit: "month" },
      tiles: [{ label: AAFB_UNIT, metric: sav(AAFB), onClick: AAFB }, { label: BMB_UNIT, metric: sav(BMB), onClick: BMB }, { label: ALFOAH_UNIT, metric: sav(ALFU), onClick: ALFU }, { label: GRAND_MILLS_UNIT, metric: sav(GMU), onClick: GMU }] },
    { id: "monthly", type: "bar", title: "Savings by month", subtitle: "AED by unit; waivers, one-off savings and Grand Mills have no month in the workbooks", dimension: "month_label", metric: sav(), filter: SAVED, stackBy: "team", sort: "date", colorBy: "categorical", orientation: "vertical" },
    { id: "insights", type: "insights", title: "What changed since the last update" },
    { id: "kpi_latest", type: "kpi", title: "Saved in the latest month", metric: sav(LATEST), good: "up", onClick: LATEST, secondary: { metric: cnt(and(LATEST, SAVED)), label: "lines, each unit's latest month" } },
    { id: "how_saved", type: "sum", title: "How the saving adds up", subtitle: "What the same work cost before, what is paid now, and the difference",
      terms: [{ label: "Cost before the change", metric: fee("old_fee", SAVED), sign: "+" }, { label: "Paid now for the same work", metric: fee("new_fee", SAVED), sign: "-" }],
      rest: { label: "Savings with no before and after on the sheet", note: "One-off savings typed as a single amount, and savings typed slightly differently from before minus after" },
      total: { label: "Total savings", metric: sav() } },
    { id: "kpi_avg", type: "kpi", title: "Saved per truck or container", metric: { agg: "ratio", field: "savings", over: "units", format: "currency", currency: CURRENCY }, good: "up", secondary: { metric: { agg: "max", field: "savings", format: "currency", currency: CURRENCY, filter: { field: "stream", op: "nin", value: [STREAMS.portRate, STREAMS.other] } }, label: "largest single saving" } },
    { id: "kpi_units", type: "kpi", title: "Trucks and containers", metric: units(), good: "up", secondary: { metric: { agg: "distinct", field: "partner", format: "integer", filter: SAVED }, label: "suppliers and customers" } },
    { id: "streams", type: "cards", title: "Where the savings come from", hideEmpty: true, minWidth: 320, items: [
      { label: "Waivers and credit notes", hint: "Money a supplier gave back or took off the bill", metric: sav(WAIV), ring: cut(WAIV), ringLabel: "of the bill", caption: { metric: fee("new_fee", WAIV), label: "net paid" }, onClick: WAIV, color: "#0f766e" },
      { label: "Resilience freight", hint: "Road and sea freight booked at cheaper rates than before", metric: sav(RESI), ring: cut(RESI), ringLabel: "cost cut", caption: { metric: units(RESI), label: "trucks and containers" }, onClick: RESI, color: "#0891b2" },
      { label: "Road border clearance", hint: "A cheaper clearing agent at the Sila border, per truck", metric: sav(ROAD), ring: cut(ROAD), ringLabel: "cost cut", caption: { metric: units(ROAD), label: "trucks" }, onClick: ROAD, color: "var(--c1)" },
      { label: "Sea port clearance", hint: "Port clearance done in-house or by a cheaper agent", metric: sav(SEA), ring: cut(SEA), ringLabel: "cost cut", caption: { metric: cnt(SEA), label: "containers" }, onClick: SEA, color: "var(--c3)" },
      { label: "Spare parts clearance", hint: "Spare parts cleared at the new, lower rates", metric: sav(SPARE), ring: cut(SPARE), ringLabel: "cost cut", caption: { metric: cnt(SPARE), label: "shipments" }, onClick: SPARE, color: "var(--c5)" },
      { label: "BMB export freight", hint: "Freight paid below the approved budget per container", metric: sav(BMBX), ring: cut(BMBX), ringLabel: "under budget", caption: { metric: cnt(BMBX), label: "containers" }, onClick: BMBX, color: "var(--c2)" },
      { label: "BMB import savings", hint: "Imports that cost less than before, or less than quoted", metric: sav(BMBI), ring: cut(BMBI), ringLabel: "cost cut", caption: { metric: cnt(BMBI), label: "shipments" }, onClick: BMBI, color: "var(--c4)" },
      { label: "Al Foah export freight", hint: "Freight cost below the price given to the sales team", metric: sav(ALF), ring: cut(ALF), ringLabel: "of the sales price kept", caption: { metric: cnt(ALF), label: "containers" }, onClick: ALF, color: "#7c5cff" },
      { label: "Khalifa Port self clearance", hint: "Clearing at Khalifa Port instead of Khor Fakkan, per shipment", metric: sav(GM), ring: cut(GM), ringLabel: "cost cut", caption: { metric: GM_SHIP, label: "shipments, standard rate" }, onClick: GM, color: "#0284c7" },
      { label: "Other savings", hint: "One-off savings typed by each unit, with no shipment list", metric: sav(OTHER), caption: { metric: typed(and(OTHER, FORECAST)), label: "forecast, not in the total" }, onClick: OTHER, color: "#db2777" },
    ] },
    { id: "before_after", type: "line", title: "Cost of the same work, before and after", subtitle: "AED per month: old cost (or budget) against what is paid now", dateField: "month", unit: "month", series: [{ label: "Before", metric: fee("old_fee"), kind: "bar" }, { label: "Now", metric: fee("new_fee"), kind: "bar" }] },
    { id: "by_stream", type: "bar", title: "Savings by stream", subtitle: "AED, largest first", dimension: "stream", metric: sav(), filter: SAVED, sort: "value", colorBy: "single", orientation: "horizontal" },
    { id: "transit_q", type: "heatmap", title: "Average transit by quarter", subtitle: "Average days from sailing to arrival, by the quarter of sailing. Darker = longer. Al Ain Food is imports by sea and road; BMB and Al Foah are exports by sea", rowDim: "team", colDim: "quarter", metric: inDays("transit_days"), filter: { field: "stream", op: "neq", value: STREAMS.bmbImport } },
    { id: "initiatives", type: "bar", title: "What changed", subtitle: "AED by initiative", dimension: "initiative", metric: sav(), colorBy: "single", orientation: "horizontal", topN: 20 },
  ], [
    { i: "hero", x: 0, y: 0, w: 5, h: 8 }, { i: "monthly", x: 5, y: 0, w: 7, h: 8 },
    { i: "insights", x: 0, y: 8, w: 12, h: 2, minH: 2 },
    { i: "how_saved", x: 0, y: 10, w: 12, h: 3 },
    { i: "kpi_latest", x: 0, y: 13, w: 4, h: 3 }, { i: "kpi_avg", x: 4, y: 13, w: 4, h: 3 }, { i: "kpi_units", x: 8, y: 13, w: 4, h: 3 },
    { i: "streams", x: 0, y: 16, w: 12, h: 11 },
    { i: "before_after", x: 0, y: 27, w: 7, h: 8 }, { i: "by_stream", x: 7, y: 27, w: 5, h: 8 },
    { i: "transit_q", x: 0, y: 35, w: 12, h: 5 },
    { i: "initiatives", x: 0, y: 40, w: 12, h: 12 },
  ]);

  const bmb = { ...page("bmb", "Export freight", [
    { id: "bmb_hero", type: "hero", title: "BMB export freight savings", metric: sav(BMBX), caption: "AED under the approved freight budget", aside: { metric: usdSum("savings_usd", BMBX), label: "in US dollars" }, progress: { metric: cut(BMBX), label: "under budget" }, trend: { dateField: "month", unit: "month" },
      tiles: [{ label: "Invoiced", metric: sav(BMB_INV), onClick: { field: "cost_status", op: "eq", value: "Invoiced" } }, { label: "Agreed, not invoiced", metric: sav(BMB_AGREED), onClick: { field: "cost_status", op: "eq", value: "Agreed rate, not invoiced yet" } }, { label: "Containers", metric: cnt(BMBX) }] },
    { id: "bmb_month", type: "bar", title: "Savings by sailing month", subtitle: "AED, invoiced and agreed", dimension: "month_label", metric: sav(BMBX), filter: BMBX, stackBy: "cost_status", sort: "date", colorBy: "status", orientation: "vertical" },
    { id: "bmb_budget", type: "kpi", title: "Budget per container", metric: { agg: "avg", field: "budget_usd", format: "currency", currency: "USD", filter: BMBX }, good: "none", secondary: { metric: { agg: "avg", field: "spent_usd", format: "currency", currency: "USD", filter: BMBX }, label: "spent on average" } },
    { id: "bmb_per", type: "kpi", title: "Saving per container", metric: { agg: "avg", field: "savings_usd", format: "currency", currency: "USD", filter: BMBX }, good: "up", secondary: { metric: { agg: "max", field: "savings_usd", format: "currency", currency: "USD", filter: BMBX }, label: "best" } },
    { id: "bmb_bls", type: "kpi", title: "Shipments (BLs)", metric: { agg: "distinct", field: "reference", format: "integer", filter: BMBX }, good: "none", secondary: { metric: cnt(BMBX), label: "containers" } },
    { id: "bmb_pending", type: "kpi", title: "No cost recorded yet", metric: cnt({ and: [BMBX, { field: "cost_status", op: "eq", value: "No cost recorded yet" }] }), good: "down", onClick: { field: "cost_status", op: "eq", value: "No cost recorded yet" }, secondary: { metric: cnt(BMB_AGREED), label: "agreed, not invoiced" } },
    { id: "bmb_country", type: "rings", title: "Destinations", subtitle: "Share of BMB savings", dimension: "country", metric: sav(BMBX), filter: BMB_COSTED, topN: 4, colors: { "United States": "var(--c3)", Canada: "var(--c4)" } },
    { id: "bmb_carrier", type: "bar", title: "Carriers", subtitle: "AED by carrier and forwarder", dimension: "cur_agent", metric: sav(BMBX), filter: BMB_COSTED, colorBy: "single", orientation: "horizontal" },
    { id: "bmb_goods", type: "bar", title: "Products shipped", subtitle: "AED by product", dimension: "commodity", metric: sav(BMBX), filter: BMB_COSTED, colorBy: "single", orientation: "horizontal", topN: 8 },
    { type: "table", id: "bmb_bl", title: "BL by BL", subtitle: "Budget, spend and saving per BL (USD); the sheet books each BL on its first container", filter: BMBX, groupBy: "reference", columns: ["reference", "date", "partner", "route", "cur_agent", "units", "budget_usd", "spent_usd", "savings_usd", "savings", "cost_status"], sort: { field: "date", dir: "desc" }, statusField: "cost_status", search: true, pageSize: 30, rowLabel: "BLs" },
    { type: "table", id: "bmb_lines", title: "Containers", subtitle: "Every container, with its share of the BL", filter: BMBX, columns: ["line", "date", "unit_ref", "reference", "partner", "commodity", "route", "budget_usd", "spent_usd", "savings_usd", "cost_status"], sort: { field: "date", dir: "desc" }, statusField: "cost_status", search: true, pageSize: 25 },
  ], [
    { i: "bmb_hero", x: 0, y: 0, w: 5, h: 8 }, { i: "bmb_month", x: 5, y: 0, w: 7, h: 8 },
    { i: "bmb_budget", x: 0, y: 8, w: 3, h: 3 }, { i: "bmb_per", x: 3, y: 8, w: 3, h: 3 }, { i: "bmb_bls", x: 6, y: 8, w: 3, h: 3 }, { i: "bmb_pending", x: 9, y: 8, w: 3, h: 3 },
    { i: "bmb_country", x: 0, y: 11, w: 4, h: 8 }, { i: "bmb_carrier", x: 4, y: 11, w: 4, h: 8 }, { i: "bmb_goods", x: 8, y: 11, w: 4, h: 8 },
    { i: "bmb_bl", x: 0, y: 19, w: 12, h: 13 },
    { i: "bmb_lines", x: 0, y: 32, w: 12, h: 13 },
  ]), unit: BMB_UNIT };

  const bmbImport = { ...page("bmb_import", "Import savings", [
    { id: "bmbi_hero", type: "hero", title: "BMB import savings", metric: sav(BMBI), caption: "AED saved on imports", aside: { metric: cnt(BMBI), label: "shipments" }, progress: { metric: cut(BMBI), label: "of the old cost cut" }, trend: { dateField: "month", unit: "month" },
      tiles: [{ label: "Old vs new cost", metric: sav(and(BMBI, { field: "initiative", op: "eq", value: "Old vs new cost" })), onClick: { field: "initiative", op: "eq", value: "Old vs new cost" } }, { label: "Quoted vs paid", metric: sav(and(BMBI, { field: "initiative", op: "eq", value: "Quoted vs paid" })), onClick: { field: "initiative", op: "eq", value: "Quoted vs paid" } }, { label: "Per shipment", metric: avg("savings", BMBI) }] },
    { id: "bmbi_month", type: "bar", title: "Savings by month", subtitle: "AED by saving type", dimension: "month_label", metric: sav(BMBI), filter: BMBI, stackBy: "initiative", sort: "date", colorBy: "categorical", orientation: "vertical" },
    { id: "bmbi_supplier", type: "bar", title: "Suppliers", subtitle: "AED by supplier", dimension: "partner", metric: sav(BMBI), filter: BMBI, colorBy: "single", orientation: "horizontal", topN: 10 },
    { id: "bmbi_change", type: "bar", title: "What changed", subtitle: "AED by change", dimension: "agent_change", metric: sav(BMBI), filter: BMBI, colorBy: "single", orientation: "horizontal", topN: 8 },
    { id: "bmbi_origin", type: "rings", title: "Origin countries", subtitle: "Share of import savings", dimension: "country", metric: sav(BMBI), filter: BMBI, topN: 5, nullLabel: "No country typed" },
    { id: "bmbi_cost", type: "bar", title: "What the saving is on", subtitle: "AED by cost type", dimension: "cost_type", metric: sav(BMBI), filter: BMBI, colorBy: "single", orientation: "horizontal", topN: 8 },
    { id: "bmbi_line", type: "bar", title: "Shipping lines", subtitle: "AED by shipping line", dimension: "ship_line", metric: sav(BMBI), filter: BMBI, colorBy: "single", orientation: "horizontal", topN: 8 },
    { type: "table", id: "bmbi_transit", bare: true, title: "Transit by origin", subtitle: "Days from sailing to arrival", labels: { country: "Origin country", tr_n: "Shipments", tr_avg: "Average transit", tr_fast: "Fastest", tr_slow: "Slowest", late: "Arrived late" }, filter: and(BMBI, HAS_TT), groupBy: "country", columns: ["country", "tr_n", "tr_avg", "tr_fast", "tr_slow", "late"], sort: { field: "tr_n", dir: "desc" }, rowLabel: "origins", pageSize: 12 },
    { type: "table", id: "bmbi_lines", title: "Import shipments", subtitle: "Every import saving: before against after", labels: { ets: "Sailing date", eta_revised: "Arrival", transit_days: "Transit (days)", where_now: "Where it is now", fpol: "Port of loading", ship_line: "Shipping line", cost_type: "Cost type", unit_ref: "Containers", commodity: "Product" }, filter: BMBI, columns: ["date", "initiative", "cost_type", "reference", "unit_ref", "partner", "commodity", "country", "fpol", "port", "ship_line", "units", "ets", "eta_revised", "transit_days", "where_now", "agent_change", "old_fee", "new_fee", "savings", "description"], sort: { field: "date", dir: "desc" }, search: true, pageSize: 25 },
  ], [
    { i: "bmbi_hero", x: 0, y: 0, w: 5, h: 8 }, { i: "bmbi_month", x: 5, y: 0, w: 7, h: 8 },
    { i: "bmbi_supplier", x: 0, y: 8, w: 4, h: 8 }, { i: "bmbi_change", x: 4, y: 8, w: 4, h: 8 }, { i: "bmbi_origin", x: 8, y: 8, w: 4, h: 8 },
    { i: "bmbi_cost", x: 0, y: 16, w: 6, h: 6 }, { i: "bmbi_line", x: 6, y: 16, w: 6, h: 6 },
    { i: "bmbi_transit", x: 0, y: 22, w: 12, h: 5 }, { i: "bmbi_lines", x: 0, y: 27, w: 12, h: 13 },
  ]), unit: BMB_UNIT };

  const alfoah = { ...page("alfoah", "Export freight margin", [
    { id: "alf_hero", type: "hero", title: "Al Foah export freight margin", metric: sav(ALF), caption: "AED between the freight price given to sales and the freight paid", aside: { metric: cnt(ALF), label: "containers" }, progress: { metric: cut(ALF), label: "of the sales price kept" }, trend: { dateField: "month", unit: "month" },
      tiles: [{ label: "Per container", metric: avg("savings", ALF) }, { label: "Loss-making", metric: cnt(ALF_LOSS), onClick: { field: "savings", op: "lt", value: 0 } }, { label: "Their loss", metric: sav(ALF_LOSS), onClick: { field: "savings", op: "lt", value: 0 } }] },
    { id: "alf_month", type: "bar", title: "Margin by loading month", subtitle: "AED, as the owner's pivot dates it", dimension: "month_label", metric: sav(ALF), filter: ALF, sort: "date", colorBy: "single", orientation: "vertical" },
    { id: "alf_given", type: "kpi", title: "Price given to sales", metric: fee("old_fee", ALF), good: "none", secondary: { metric: fee("new_fee", ALF), label: "freight paid" } },
    { id: "alf_best", type: "kpi", title: "Best container", metric: { agg: "max", field: "savings", format: "currency", currency: CURRENCY, filter: ALF }, good: "none", secondary: { metric: { agg: "min", field: "savings", format: "currency", currency: CURRENCY, filter: ALF }, label: "worst" } },
    { id: "alf_customers", type: "kpi", title: "Customers", metric: { agg: "distinct", field: "partner", format: "integer", filter: ALF }, good: "none", secondary: { metric: { agg: "distinct", field: "country", format: "integer", filter: ALF }, label: "countries" } },
    { id: "alf_loss_kpi", type: "kpi", title: "Containers at a loss", metric: cnt(ALF_LOSS), good: "down", onClick: { field: "savings", op: "lt", value: 0 }, secondary: { metric: sav(ALF_LOSS), label: "lost on them" } },
    { id: "alf_customer", type: "bar", title: "Customers", subtitle: "AED margin by customer", dimension: "partner", metric: sav(ALF), filter: ALF, colorBy: "single", orientation: "horizontal", share: false },
    { id: "alf_country", type: "bar", title: "Destinations", subtitle: "AED margin by country, every country", dimension: "country", metric: sav(ALF), filter: ALF, colorBy: "single", orientation: "horizontal", share: false },
    { id: "alf_carrier", type: "bar", title: "Carriers", subtitle: "AED margin by carrier", dimension: "cur_agent", metric: sav(ALF), filter: ALF, colorBy: "single", orientation: "horizontal", share: false },
    { type: "table", id: "alf_losses", title: "Containers at a loss", subtitle: "AED: what each one cost, line by line, against the price given to sales; worst first", filter: ALF_LOSS, bare: true, wrap: ["customer", "lane"], labels: { unit_ref: "Container", lane: "Route", partner: "Customer", cost_carrier: "Carrier", cost_transport: "Transport", cost_clearance: "Clearance", cost_docs: "Documents", cost_extra: "Additional", freight_paid: "Total paid", price_sales: "Price to sales", margin_aed: "Margin" }, columns: ["customer", "unit_ref", "lane", "cost_carrier", "cost_transport", "cost_clearance", "cost_docs", "cost_extra", "freight_paid", "price_sales", "margin_aed"], sort: { field: "margin_aed", dir: "asc" }, pageSize: 12, openFrom: ["alf_loss_kpi", "alf_hero"],
      // The reason for the largest loss, in the owner's words (22 Dec 2026).
      notes: [{ field: "unit_ref", value: "FFAU1334026", title: "Why this container lost money", facts: ["freight_paid", "price_sales", "margin_aed"],
        steps: [{ label: "Saudi Arabia by road" }, { label: "Rejected by Saudi Customs", bad: true }, { label: "Back to the UAE" }, { label: "Feeder vessel to Dammam" }, { label: "Rail to Riyadh" }, { label: "Jeddah" }, { label: "Sea freight to Southampton" }],
        body: ["Due to geopolitical disruptions, shipments were initially diverted via Saudi Arabia by road. However, Saudi Customs rejected the non-palletized cargo, resulting in the containers being returned to the UAE. The shipments were subsequently rerouted via feeder vessel to Dammam, rail to Riyadh, onward transportation to Jeddah, and sea freight to Southampton.",
          "As customers were charged based on the previously agreed freight rates, the additional transportation, handling and rerouting costs were absorbed by the company, resulting in a reduction in overall freight cost savings."] }] },
    { id: "alf_costs", type: "cards", title: "Where the freight money goes", items: [
      { label: "Carrier", metric: money("cost_carrier", ALF), caption: { metric: share("cost_carrier"), label: "of the cost" }, color: "#7c5cff" },
      { label: "Transport", metric: money("cost_transport", ALF), caption: { metric: share("cost_transport"), label: "of the cost" }, color: "var(--c3)" },
      { label: "Clearance", metric: money("cost_clearance", ALF), caption: { metric: share("cost_clearance"), label: "of the cost" }, color: "var(--c6)" },
      { label: "Documentation", metric: money("cost_docs", ALF), caption: { metric: share("cost_docs"), label: "of the cost" }, color: "var(--c5)" },
      { label: "Additional charges", metric: money("cost_extra", ALF), caption: { metric: share("cost_extra"), label: "of the cost" }, color: "var(--c2)" },
    ] },
    { id: "alf_status", type: "rings", title: "Shipment status", subtitle: "Containers by status", dimension: "ship_status", metric: cnt(ALF), filter: ALF, topN: 12, nullLabel: "No status typed" },
    { id: "alf_incoterms", type: "bar", title: "Incoterms", subtitle: "AED margin by incoterm", dimension: "incoterms", metric: sav(ALF), filter: ALF, colorBy: "single", orientation: "horizontal", share: false },
    { type: "table", id: "alf_lines", title: "Containers", subtitle: "Every container on the sheet with all its details; margin as typed", filter: ALF, columns: ["unit_ref", "partner", "sales_person", "booking", "reference", "incoterms", "vessel", "cur_agent", "container_type", "weight_t", "commodity", "port", "fpol", "pod", "country", "loading_date", "ets", "eta", "eta_revised", "transit_days", "delay_days", "ship_status", "where_now", "cost_carrier", "cost_transport", "cost_clearance", "cost_docs", "cost_extra", "new_fee", "old_fee", "savings"], sort: { field: "loading_date", dir: "desc" }, search: true, pageSize: 30 },
  ], [
    { i: "alf_hero", x: 0, y: 0, w: 5, h: 8 }, { i: "alf_month", x: 5, y: 0, w: 7, h: 8 },
    { i: "alf_given", x: 0, y: 8, w: 3, h: 3 }, { i: "alf_best", x: 3, y: 8, w: 3, h: 3 }, { i: "alf_customers", x: 6, y: 8, w: 3, h: 3 }, { i: "alf_loss_kpi", x: 9, y: 8, w: 3, h: 3 },
    { i: "alf_customer", x: 0, y: 11, w: 6, h: 16 }, { i: "alf_country", x: 6, y: 11, w: 6, h: 16 },
    { i: "alf_carrier", x: 0, y: 27, w: 6, h: 10 }, { i: "alf_status", x: 6, y: 27, w: 6, h: 10 },
    { i: "alf_costs", x: 0, y: 37, w: 12, h: 3 },
    { i: "alf_incoterms", x: 0, y: 40, w: 12, h: 5 },
    { i: "alf_losses", x: 0, y: 45, w: 12, h: 13 },
    { i: "alf_lines", x: 0, y: 58, w: 12, h: 16 },
  ]), unit: ALFOAH_UNIT };

  const road = page("road", "Road", [
    { id: "road_hero", type: "hero", title: "Savings at the Sila border", metric: sav(ROAD), caption: "AED, Al Sahal → Al Gharbeya", aside: { metric: units(ROAD), label: "trucks cleared" }, progress: { metric: cut(ROAD), label: "of the old fees cut" }, trend: { dateField: "month", unit: "month" },
      tiles: [{ label: "Import trucks", metric: units(and(ROAD, IMPORT)), onClick: IMPORT }, { label: "Export trucks", metric: units(and(ROAD, EXPORT)), onClick: EXPORT }, { label: "Fee per truck now", metric: perUnit("new_fee", ROAD) }] },
    { id: "road_month", type: "bar", title: "Savings by month", subtitle: "AED, imports and exports", dimension: "month_label", metric: sav(ROAD), filter: ROAD, stackBy: "direction", sort: "date", colorBy: "categorical", orientation: "vertical" },
    { id: "road_fee", type: "kpi", title: "Fee per truck, before", metric: perUnit("old_fee", ROAD), good: "none", secondary: { metric: perUnit("new_fee", ROAD), label: "now" } },
    { id: "road_count", type: "kpi", title: "Clearances", metric: cnt(ROAD), good: "none", secondary: { metric: units(ROAD), label: "trucks (one clearance can cover several)" } },
    { id: "road_country", type: "rings", title: "Countries", subtitle: "Share of road savings", dimension: "country", metric: sav(ROAD), filter: ROAD, topN: 5, nullLabel: "No country typed" },
    { id: "road_partner", type: "bar", title: "Suppliers and customers", subtitle: "AED by company", dimension: "partner", metric: sav(ROAD), filter: ROAD, colorBy: "single", orientation: "horizontal", topN: 10 },
    { id: "road_direction", type: "bar", title: "Imports and exports", subtitle: "AED by direction", dimension: "direction", metric: sav(ROAD), filter: ROAD, colorBy: "single", orientation: "horizontal" },
    { type: "table", id: "road_lines", title: "Road clearances", subtitle: "Every clearance counted", columns: regCols(["direction", "country", "partner", "reference", "units"]), filter: ROAD, sort: { field: "date", dir: "desc" }, search: true, pageSize: 25 },
  ], [
    { i: "road_hero", x: 0, y: 0, w: 5, h: 8 }, { i: "road_month", x: 5, y: 0, w: 7, h: 8 },
    { i: "road_fee", x: 0, y: 8, w: 3, h: 3 }, { i: "road_count", x: 3, y: 8, w: 3, h: 3 }, { i: "road_direction", x: 6, y: 8, w: 6, h: 3 },
    { i: "road_country", x: 0, y: 11, w: 4, h: 8 }, { i: "road_partner", x: 4, y: 11, w: 8, h: 8 },
    { i: "road_lines", x: 0, y: 19, w: 12, h: 13 },
  ]);

  const sea = page("sea", "Sea", [
    { id: "sea_hero", type: "hero", title: "Savings on sea clearances", metric: sav(SEA), caption: "AED, port clearance taken in-house or to ARS", aside: { metric: cnt(SEA), label: "containers" }, progress: { metric: cut(SEA), label: "of the old fees cut" }, trend: { dateField: "month", unit: "month" },
      tiles: [{ label: "Declarations", metric: { agg: "distinct", field: "boe", format: "integer", filter: SEA } }, { label: "Suppliers", metric: { agg: "distinct", field: "partner", format: "integer", filter: SEA } }, { label: "Per container", metric: avg("savings", SEA) }] },
    { id: "sea_month", type: "bar", title: "Savings by month", subtitle: "AED by port", dimension: "month_label", metric: sav(SEA), filter: SEA, stackBy: "port", sort: "date", colorBy: "categorical", orientation: "vertical" },
    { id: "sea_port", type: "rings", title: "Ports", subtitle: "Share of sea savings", dimension: "port", metric: sav(SEA), filter: SEA, topN: 4 },
    { id: "sea_change", type: "bar", title: "Who clears now", subtitle: "AED by previous → current agent", dimension: "agent_change", metric: sav(SEA), filter: SEA, colorBy: "single", orientation: "horizontal" },
    { id: "sea_supplier", type: "bar", title: "Suppliers", subtitle: "AED by supplier", dimension: "partner", metric: sav(SEA), filter: SEA, colorBy: "single", orientation: "horizontal", topN: 8 },
    { id: "sea_origin", type: "bar", title: "Origin countries", subtitle: "AED by country of origin", dimension: "country", metric: sav(SEA), filter: SEA, colorBy: "single", orientation: "horizontal", topN: 8 },
    { id: "sea_commodity", type: "bar", title: "Commodities", subtitle: "AED by commodity", dimension: "commodity", metric: sav(SEA), filter: SEA, colorBy: "single", orientation: "horizontal", topN: 8 },
    { id: "sea_fees", type: "auxTable", title: "Fee lines, before and after", subtitle: "Per fee charged on sea clearances (AED)", sheet: "fee_lines_sea", sort: { field: "difference", dir: "desc" }, rowLabel: "fee lines", pageSize: 20 },
    { type: "table", id: "sea_lines", title: "Sea clearances", subtitle: "Every container counted", columns: regCols(["port", "partner", "commodity", "unit_ref", "agent_change"]), filter: SEA, sort: { field: "date", dir: "desc" }, search: true, pageSize: 25 },
  ], [
    { i: "sea_hero", x: 0, y: 0, w: 5, h: 8 }, { i: "sea_month", x: 5, y: 0, w: 7, h: 8 },
    { i: "sea_port", x: 0, y: 8, w: 4, h: 10 }, { i: "sea_fees", x: 4, y: 8, w: 8, h: 6 }, { i: "sea_change", x: 4, y: 14, w: 8, h: 4 },
    { i: "sea_supplier", x: 0, y: 18, w: 4, h: 8 }, { i: "sea_origin", x: 4, y: 18, w: 4, h: 8 }, { i: "sea_commodity", x: 8, y: 18, w: 4, h: 8 },
    { i: "sea_lines", x: 0, y: 26, w: 12, h: 13 },
  ]);

  const other = page("other", "Spare parts", [
    { id: "oth_hero", type: "hero", title: "Spare parts clearance", metric: sav(SPARE), caption: "AED saved, Al Sahal at new rates", aside: { metric: cnt(SPARE), label: "shipments" }, progress: { metric: cut(SPARE), label: "of the old fees cut" }, trend: { dateField: "month", unit: "month" },
      tiles: [{ label: "Fees before", metric: fee("old_fee", SPARE) }, { label: "Fees now", metric: fee("new_fee", SPARE) }, { label: "Per shipment", metric: avg("savings", SPARE) }] },
    { id: "oth_month", type: "bar", title: "Savings by month", subtitle: "AED", dimension: "month_label", metric: sav(SPARE), filter: SPARE, sort: "date", colorBy: "single", orientation: "vertical" },
    { id: "oth_port", type: "bar", title: "Ports", subtitle: "AED by port", dimension: "port", metric: sav(SPARE), filter: SPARE, colorBy: "single", orientation: "horizontal", topN: 10 },
    { id: "oth_fees", type: "auxTable", title: "Fee lines, before and after", subtitle: "Per fee charged (AED)", sheet: "fee_lines_other", columns: ["component", "before", "after", "difference", "cut", "lines"], sort: { field: "difference", dir: "desc" }, rowLabel: "fee lines", pageSize: 20 },
    { type: "table", id: "oth_lines", title: "Shipments", subtitle: "AED, every spare parts shipment counted", bare: true, wrap: ["route"], labels: { port: "Port", route: "Route", old_fee: "Old fee", new_fee: "New fee", savings: "Saved" }, columns: regCols(["port", "route", "reference"]), filter: SPARE, sort: { field: "date", dir: "desc" }, search: true, pageSize: 35 },
  ], [
    { i: "oth_hero", x: 0, y: 0, w: 5, h: 8 }, { i: "oth_month", x: 5, y: 0, w: 7, h: 8 },
    { i: "oth_port", x: 0, y: 8, w: 5, h: 6 }, { i: "oth_fees", x: 5, y: 8, w: 7, h: 6 },
    { i: "oth_lines", x: 0, y: 14, w: 12, h: 14 },
  ]);

  const SHIP = ALF;
  const ARRIVED = and(ALF, { field: "where_now", op: "eq", value: "Arrived" });
  const tonnes = (filter?: FilterExpr): MetricSpec => ({ agg: "sum", field: "weight_t", format: "integer", ...(filter ? { filter } : {}) });
  const avgDays = (field: string, filter?: FilterExpr): MetricSpec => ({ agg: "avg", field, format: "decimal", decimals: 1, ...(filter ? { filter } : {}) });
  const perTon = (field: string, filter?: FilterExpr): MetricSpec => ({ agg: "ratio", field, over: "weight_t", format: "currency", currency: CURRENCY, ...(filter ? { filter } : {}) });
  const SHIP_LABELS = { cost_per_t: "Cost per ton (AED)", weight_t: "Tonnage", planned_days: "Planned (days)", late: "Late", delay_avg: "Avg delay", delay_max: "Longest", margin_per: "Margin each (AED)" };
  const shipCols = ["containers", "weight_t", "cost_per_t", "transit_days", "planned_days", "late", "on_time", "delay_avg", "delay_max"];
  const conts = (filter?: FilterExpr): MetricSpec => ({ agg: "sum", field: "containers", format: "integer", ...(filter ? { filter } : {}) });
  const ship = { ...page("alfoah_ship", "Shipments & transit", [
    { id: "ash_cont", type: "kpi", title: "Containers moved", metric: conts(SHIP), good: "none", secondary: { metric: { agg: "distinct", field: "country", format: "integer", filter: SHIP }, label: "countries" } },
    { id: "ash_ton", type: "kpi", title: "Tonnage", metric: tonnes(SHIP), good: "none", secondary: { metric: { agg: "ratio", field: "weight_t", over: "containers", format: "decimal", decimals: 1, filter: SHIP }, label: "t per container" } },
    { id: "ash_cpt", type: "kpi", title: "Cost per ton", metric: perTon("new_fee", SHIP), good: "down", secondary: { metric: perTon("old_fee", SHIP), label: "per ton given to sales" } },
    { id: "ash_tt", type: "kpi", title: "Average transit", metric: inDays("transit_days", ARRIVED), good: "none", secondary: { metric: inDays("transit_days", SHIP), label: "incl. still at sea" } },
    { id: "ash_ontime", type: "kpi", title: "Arrived on time", metric: { agg: "avg", field: "on_time", format: "percent", filter: SHIP }, good: "up", secondary: { metric: { agg: "sum", field: "late", format: "integer", filter: SHIP }, label: "containers later than the first ETA" } },
    quarterBar("ash_q", SHIP), quarterTable("ash_q_tbl", SHIP, "Containers", { wait_days: "Loading to sailing" }), quarterCountries("ash_q_cty", SHIP),
    { id: "ash_wait", type: "kpi", title: "Loading to sailing", metric: inDays("wait_days", SHIP), good: "down", secondary: { metric: inDays("wait_days", SHIP, "max"), label: "the longest wait" } },
    { id: "ash_wait_q", type: "bar", title: "Loading to sailing by quarter", subtitle: "Days waiting before sailing", dimension: "quarter", metric: inDays("wait_days", SHIP), filter: and(SHIP, { field: "wait_days", op: "notNull" }), sort: "date", colorBy: "single", orientation: "vertical", share: false },
    { type: "table", id: "ash_wait_line", bare: true, title: "Loading to sailing by shipping line and country", subtitle: "Days waiting before sailing, then days at sea", labels: { carrier: "Shipping line", country: "Country", tr_n: "Containers", wait_days: "Loading to sailing", wait_max: "Longest wait", tr_avg: "Average transit" }, filter: and(SHIP, { field: "wait_days", op: "notNull" }), groupBy: "line_country", columns: ["carrier", "country", "tr_n", "wait_days", "wait_max", "tr_avg"], sort: { field: "line_country", dir: "asc" }, rowLabel: "line and country pairs", pageSize: 60 },
    { id: "ash_m_cont", type: "bar", title: "Containers every month", subtitle: "By loading month", dimension: "month_label", metric: conts(SHIP), filter: SHIP, sort: "date", colorBy: "single", orientation: "vertical" },
    { id: "ash_m_ton", type: "bar", title: "Tonnage every month", subtitle: "Tonnes, by loading month", dimension: "month_label", metric: tonnes(SHIP), filter: SHIP, sort: "date", colorBy: "single", orientation: "vertical" },
    { type: "table", id: "ash_months", bare: true, labels: SHIP_LABELS, title: "Month by month", subtitle: "Containers, tonnage, transit and margin by loading month", filter: SHIP, groupBy: "month_label", columns: ["month_label", "containers", "weight_t", "cost_per_t", "transit_days", "late", "margin_aed"], sort: { field: "loading_date", dir: "asc" }, rowLabel: "months", pageSize: 13 },
    { id: "ash_where", type: "rings", title: "Where they are now", subtitle: "By their dates", dimension: "where_now", metric: cnt(SHIP), filter: SHIP, topN: 6, colors: { "Arrived": "var(--pos)", "At sea": "var(--c3)", "Not sailed yet": "var(--c5)" } },
    { type: "table", id: "ash_country", bare: true, labels: SHIP_LABELS, title: "Transit time by country", subtitle: "Arrived containers: days from sailing to arrival", filter: ARRIVED, groupBy: "country", columns: ["country", ...shipCols], sort: { field: "containers", dir: "desc" }, rowLabel: "countries", pageSize: 30 },
    { type: "table", id: "ash_country_all", bare: true, labels: SHIP_LABELS, title: "Transit time by country, including containers still at sea", subtitle: "Days from sailing to the latest ETA", filter: SHIP, groupBy: "country", columns: ["country", ...shipCols], sort: { field: "containers", dir: "desc" }, rowLabel: "countries", pageSize: 30 },
    { type: "table", id: "ash_lane", bare: true, labels: SHIP_LABELS, title: "Transit time from FPOL to destination", subtitle: "Every route: port of loading → port of discharge, days from sailing to the latest ETA", filter: SHIP, groupBy: "lane", columns: ["lane", "country", "containers", "weight_t", "cost_per_t", "transit_days", "planned_days", "late", "on_time", "delay_avg"], sort: { field: "containers", dir: "desc" }, rowLabel: "routes", pageSize: 25 },
    { type: "table", id: "ash_line", bare: true, labels: SHIP_LABELS, title: "Shipping line performance", subtitle: "Per carrier: volume, transit, delay against the first ETA (below zero = arrived early) and margin per container", filter: SHIP, groupBy: "carrier", columns: ["carrier", ...shipCols, "margin_per"], sort: { field: "containers", dir: "desc" }, rowLabel: "shipping lines", pageSize: 20 },
    { id: "ash_line_late", type: "bar", title: "Share arriving late, by shipping line", subtitle: "Containers whose latest ETA is after the first ETA", dimension: "carrier", metric: { agg: "avg", field: "late", format: "percent", filter: SHIP }, filter: SHIP, colorBy: "single", orientation: "horizontal", share: false },
    { id: "ash_line_tt", type: "bar", title: "Average transit by shipping line", subtitle: "Days from sailing to the latest ETA", dimension: "carrier", metric: avgDays("transit_days", SHIP), filter: SHIP, colorBy: "single", orientation: "horizontal", share: false },
    { id: "ash_sales_heat", type: "heatmap", title: "Sales person per month", subtitle: "Containers by loading month", rowDim: "sales_person", colDim: "month_label", metric: conts(SHIP) },
    { type: "table", id: "ash_sales", title: "Sales person totals", subtitle: "Containers, tonnage and margin; pick a month in the Month filter to see one month", filter: SHIP, groupBy: "sales_person", columns: ["sales_person", "containers", "weight_t", "transit_days", "late", "margin_per", "margin_aed"], sort: { field: "containers", dir: "desc" }, rowLabel: "sales people", pageSize: 20 },
    { type: "table", id: "ash_behind", title: "Status to update in the sheet", subtitle: "The dates say the container has sailed or arrived; the typed status has not caught up", filter: and(SHIP, { field: "status_behind", op: "notNull" }), columns: ["unit_ref", "customer", "carrier", "ets", "eta_revised", "ship_status", "status_behind"], sort: { field: "eta_revised", dir: "asc" }, pageSize: 15, search: true },
  ], [
    { i: "ash_cont", x: 0, y: 0, w: 2, h: 3 }, { i: "ash_ton", x: 2, y: 0, w: 2, h: 3 }, { i: "ash_cpt", x: 4, y: 0, w: 2, h: 3 }, { i: "ash_wait", x: 6, y: 0, w: 2, h: 3 }, { i: "ash_tt", x: 8, y: 0, w: 2, h: 3 }, { i: "ash_ontime", x: 10, y: 0, w: 2, h: 3 },
    { i: "ash_m_cont", x: 0, y: 3, w: 6, h: 8 }, { i: "ash_m_ton", x: 6, y: 3, w: 6, h: 8 },
    { i: "ash_months", x: 0, y: 11, w: 8, h: 9 }, { i: "ash_where", x: 8, y: 11, w: 4, h: 9 },
    { i: "ash_country", x: 0, y: 20, w: 12, h: 12 },
    { i: "ash_country_all", x: 0, y: 32, w: 12, h: 14 },
    { i: "ash_lane", x: 0, y: 46, w: 12, h: 17 },
    { i: "ash_line", x: 0, y: 63, w: 12, h: 10 },
    { i: "ash_line_late", x: 0, y: 73, w: 6, h: 9 }, { i: "ash_line_tt", x: 6, y: 73, w: 6, h: 9 },
    { i: "ash_sales_heat", x: 0, y: 82, w: 12, h: 7 },
    { i: "ash_sales", x: 0, y: 89, w: 12, h: 8 },
    { i: "ash_behind", x: 0, y: 97, w: 12, h: 12 },
  ]), unit: ALFOAH_UNIT };
  ship.grid = withRow(withRow(ship.grid, 3, 7, [{ i: "ash_q", x: 0, w: 5 }, { i: "ash_q_tbl", x: 5, w: 7 }]), 10, 17, [{ i: "ash_q_cty", x: 0, w: 12 }]);
  ship.grid = withRow(withRow(ship.grid, 10, 17, [{ i: "ash_wait_line", x: 0, w: 12 }]), 10, 7, [{ i: "ash_wait_q", x: 0, w: 12 }]);
  // BMB shipments & transit: the same reading as Al Foah's, on BMB's export containers.
  const BS = BMBX;
  const B_ARR = and(BMBX, { field: "where_now", op: "eq", value: "Arrived" });
  const B_SEA = and(BMBX, { field: "where_now", op: "eq", value: "At sea" });
  const bDays = (field: string, filter?: FilterExpr): MetricSpec => ({ agg: "avg", field, format: "decimal", decimals: 1, ...(filter ? { filter } : {}) });
  const bConts = (filter?: FilterExpr): MetricSpec => ({ agg: "sum", field: "containers", format: "integer", ...(filter ? { filter } : {}) });
  const bCols = ["containers", "transit_days", "planned_days", "late", "on_time", "delay_avg", "delay_max", "saving_per"];
  const bmbShip = { ...page("bmb_ship", "Shipments & transit", [
    { id: "bsh_tt", type: "kpi", title: "Average transit", metric: inDays("transit_days", B_ARR), good: "none", secondary: { metric: inDays("transit_days", BS), label: "incl. still at sea" } },
    { id: "bsh_ontime", type: "kpi", title: "Arrived on time", metric: { agg: "avg", field: "on_time", format: "percent", filter: BS }, good: "up", secondary: { metric: { agg: "sum", field: "late", format: "integer", filter: BS }, label: "containers later than the first ETA" } },
    { id: "bsh_sea", type: "kpi", title: "At sea now", metric: bConts(B_SEA), good: "none", onClick: { field: "where_now", op: "eq", value: "At sea" }, secondary: { metric: { agg: "distinct", field: "reference", format: "integer", filter: B_SEA }, label: "BLs" } },
    { id: "bsh_next", type: "kpi", title: "Next arrival in", metric: { agg: "min", field: "days_to_arrive", format: "days", filter: B_SEA }, good: "none", secondary: { metric: bConts(and(BMBX, { field: "where_now", op: "eq", value: "Not sailed yet" })), label: "containers not sailed yet" } },
    quarterBar("bsh_q", BS), quarterTable("bsh_q_tbl", BS, "Containers"), quarterCountries("bsh_q_cty", BS),
    { id: "bsh_month", type: "bar", title: "Containers by sailing month", subtitle: "Where each month's containers are now", dimension: "month_label", stackBy: "where_now", metric: bConts(BS), filter: BS, sort: "date", colorBy: "status", orientation: "vertical" },
    { id: "bsh_where", type: "rings", title: "Where they are now", subtitle: "By their dates", dimension: "where_now", metric: bConts(BS), filter: BS, topN: 6, colors: { "Arrived": "var(--pos)", "At sea": "var(--c3)", "Not sailed yet": "var(--c5)" } },
    { type: "table", id: "bsh_dest", title: "Transit time by destination", subtitle: "Days from sailing to the actual arrival, else the latest ETA", filter: BS, groupBy: "pod", columns: ["pod", ...bCols], sort: { field: "containers", dir: "desc" }, rowLabel: "destinations", pageSize: 10 },
    { type: "table", id: "bsh_line", title: "Transit time by carrier", subtitle: "Volume, transit, delay against the first ETA (from the typed revised ETA and actual arrival) and saving per container", filter: BS, groupBy: "carrier", columns: ["carrier", ...bCols], sort: { field: "containers", dir: "desc" }, rowLabel: "carriers", pageSize: 10 },
    { type: "table", id: "bsh_at_sea", title: "Containers at sea", subtitle: "Sailed, not arrived yet, next arrival first", filter: B_SEA, columns: ["unit_ref", "reference", "customer", "pod", "carrier", "ets", "eta", "eta_revised", "transit_days"], sort: { field: "eta_revised", dir: "asc" }, pageSize: 15, search: true },
    { type: "table", id: "bsh_check", title: "Status to check", subtitle: "Past the ETA, but no actual arrival typed in the template yet", filter: and(BMBX, { field: "status_behind", op: "notNull" }), columns: ["unit_ref", "reference", "customer", "pod", "carrier", "ets", "eta_revised", "status_behind"], sort: { field: "eta_revised", dir: "asc" }, pageSize: 15, search: true },
  ], [
    { i: "bsh_tt", x: 0, y: 0, w: 3, h: 3 }, { i: "bsh_ontime", x: 3, y: 0, w: 3, h: 3 }, { i: "bsh_sea", x: 6, y: 0, w: 3, h: 3 }, { i: "bsh_next", x: 9, y: 0, w: 3, h: 3 },
    { i: "bsh_month", x: 0, y: 3, w: 8, h: 8 }, { i: "bsh_where", x: 8, y: 3, w: 4, h: 8 },
    { i: "bsh_dest", x: 0, y: 11, w: 12, h: 4 },
    { i: "bsh_line", x: 0, y: 15, w: 12, h: 5 },
    { i: "bsh_at_sea", x: 0, y: 20, w: 12, h: 10 },
    { i: "bsh_check", x: 0, y: 30, w: 12, h: 11 },
  ]), unit: BMB_UNIT };
  bmbShip.grid = withRow(withRow(bmbShip.grid, 3, 7, [{ i: "bsh_q", x: 0, w: 5 }, { i: "bsh_q_tbl", x: 5, w: 7 }]), 10, 4, [{ i: "bsh_q_cty", x: 0, w: 12 }]);
  const tie = page("tie", "Reconciliation", [
    { id: "recon", type: "auxTable", title: "Every sheet against the dashboard", subtitle: "AED: what each sheet holds, what its own summary says, and what is counted here", sheet: "reconciliation", columns: ["unit", "sheet", "rows", "sheet_savings", "summary", "duplicates", "counted_savings", "note"], rowLabel: "sheets", pageSize: 20 },
    { id: "fees_all", type: "auxTable", title: "Fee lines, before and after", subtitle: "Every fee charged, by stream (AED); the difference can exceed the stated savings where a sheet leaves a fee out of its savings", sheet: "fee_lines", rowLabel: "fee lines", pageSize: 30 },
    { id: "rates", type: "auxTable", title: "Contract rate cards", subtitle: "Clearance and transport rates on the previous agents' contracts, transcribed from the contract pages pasted in the workbook", sheet: "contract_rates", rowLabel: "rates", pageSize: 60 },
  ], [
    { i: "recon", x: 0, y: 0, w: 12, h: 24 },
    { i: "fees_all", x: 0, y: 24, w: 12, h: 9 },
    { i: "rates", x: 0, y: 33, w: 12, h: 14 },
  ]);

  // Al Ain Food: waivers, credit notes and the resilience programme, each with the rows that prove it.
  const FRT: FilterExpr = { field: "stream", op: "in", value: [STREAMS.waiver, STREAMS.resilience] };
  const TRUCKS: FilterExpr = { field: "initiative", op: "eq", value: "Resilience road freight" };
  const BACKED = and(FRT, { field: "cost_status", op: "in", value: ["Truck by truck", "BL by BL"] });
  const BLS = and(FRT, { field: "cost_status", op: "eq", value: "BL by BL" });
  const truckStage = (v: string) => cnt(and(TRUCKS, { field: "ship_status", op: "eq", value: v }));
  const freight = { ...page("freight", "Freight & waivers", [
    { id: "frt_hero", type: "hero", title: "Freight, waivers and credit notes", metric: { ...sav(FRT), decimals: 2 }, caption: "AED saved or recovered", aside: { metric: fee("old_fee", FRT), label: "original value" }, progress: { metric: cut(FRT), label: "of the original value saved" },
      tiles: [{ label: "Waivers and credit notes", metric: sav(WAIV), onClick: WAIV }, { label: "Resilience freight", metric: sav(RESI), onClick: RESI }] },
    { id: "frt_prog", type: "bar", title: "Savings by programme", subtitle: "AED, original value minus net paid", dimension: "initiative", metric: sav(FRT), filter: FRT, colorBy: "single", orientation: "horizontal" },
    { id: "frt_paid", type: "kpi", title: "Net paid", metric: fee("new_fee", FRT), good: "none", secondary: { metric: fee("old_fee", FRT), label: "original value" } },
    { id: "frt_backed", type: "kpi", title: "Backed by trucks or BLs", metric: sav(BACKED), good: "none", onClick: { field: "cost_status", op: "in", value: ["Truck by truck", "BL by BL"] }, secondary: { metric: sav(and(FRT, { field: "cost_status", op: "eq", value: "No supporting rows in the workbook" })), label: "on the savings sheet only" } },
    { id: "frt_trucks", type: "kpi", title: "Resilience trucks", metric: cnt(TRUCKS), good: "none", secondary: { metric: avg("savings", TRUCKS), label: "saved per truck" } },
    { id: "frt_bls", type: "kpi", title: "BLs", metric: cnt(BLS), good: "none", secondary: { metric: units(BLS), label: "containers" } },
    { id: "frt_match", type: "auxTable", title: "The savings sheet against this dashboard", subtitle: "AED: every line of the savings sheet, what is counted here, and the proof behind it", sheet: "savings_sheet", columns: ["line", "original", "paid", "claimed", "counted", "diff", "match", "note"], statusField: "match", rowLabel: "lines", pageSize: 20 },
    { id: "frt_where", type: "rings", title: "Where the trucks are", subtitle: "By the status typed on the sheet", dimension: "ship_status", metric: cnt(TRUCKS), filter: TRUCKS, topN: 4, colors: { Delivered: "var(--pos)", "On the way": "var(--c3)", "Not loaded yet": "var(--warn-mark)" }, headline: { metric: truckStage("Delivered"), label: "delivered" } },
    { type: "table", id: "frt_shippers", title: "Trucks by shipper", subtitle: "AED, previous cost against the resilience cost", bare: true, labels: FRT_LABELS, filter: TRUCKS, groupBy: "partner", columns: ["partner", "units", "original_value", "net_paid", "savings"], sort: { field: "savings", dir: "desc" }, rowLabel: "shippers", pageSize: 10 },
    { type: "table", id: "frt_truck_list", title: "Resilience trucks", subtitle: "AED, every truck on the sheet, latest loading first", bare: true, labels: FRT_LABELS, filter: TRUCKS, columns: ["unit_ref", "partner", "route", "loading_date", "ship_status", "whereabouts", "original_value", "net_paid", "savings"], sort: { field: "loading_date", dir: "desc" }, statusField: "ship_status", search: true, pageSize: 60, rowLabel: "trucks" },
    { type: "table", id: "frt_bl_list", title: "BLs behind the credit note and the resilience sea freight", subtitle: "AED, ocean freight before and after", bare: true, labels: { ...FRT_LABELS, partner: "Supplier", units: "Containers" }, filter: BLS, columns: ["reference", "initiative", "partner", "route", "eta", "units", "original_value", "net_paid", "savings"], sort: { field: "eta", dir: "desc" }, search: true, pageSize: 30, rowLabel: "BLs" },
  ], [
    { i: "frt_hero", x: 0, y: 0, w: 5, h: 6 }, { i: "frt_prog", x: 5, y: 0, w: 7, h: 6 },
    { i: "frt_paid", x: 0, y: 6, w: 3, h: 3 }, { i: "frt_backed", x: 3, y: 6, w: 3, h: 3 }, { i: "frt_trucks", x: 6, y: 6, w: 3, h: 3 }, { i: "frt_bls", x: 9, y: 6, w: 3, h: 3 },
    { i: "frt_match", x: 0, y: 9, w: 12, h: 11 },
    { i: "frt_where", x: 0, y: 20, w: 5, h: 7 }, { i: "frt_shippers", x: 5, y: 20, w: 7, h: 7 },
    { i: "frt_truck_list", x: 0, y: 27, w: 12, h: 14 },
    { i: "frt_bl_list", x: 0, y: 41, w: 12, h: 17 },
  ]), unit: AAFB_UNIT };

  // Al Ain Food: the list of import shipments, by sea and by road.
  const TRK: FilterExpr = { field: "stream", op: "eq", value: STREAMS.track };
  const TSEA = and(TRK, { field: "mode", op: "eq", value: "Sea" });
  const TROAD = and(TRK, { field: "mode", op: "eq", value: "Road" });
  const stage = (v: string) => and(TRK, { field: "ship_stage", op: "eq", value: v });
  const BE: FilterExpr = { field: "country", op: "eq", value: "Belgium" };
  const usual = (filter: FilterExpr): MetricSpec => ({ agg: "median", field: "transit_days", format: "days", filter });
  const shipped = (filter: FilterExpr): MetricSpec => ({ agg: "sum", field: "ship_units", format: "integer", filter });
  const charges = (filter: FilterExpr): MetricSpec => ({ agg: "sum", field: "port_charges", format: "currency", currency: CURRENCY, decimals: 2, filter });
  const TL = { shipments: "Shipments", ship_units: "Containers", tt_avg: "Average", tt_min: "Fastest", tt_max: "Slowest", cur_agent: "Shipping line", partner: "Supplier", commodity: "Goods", reference: "BL or truck", ets: "Departure", eta_revised: "ETA", port_charges: "Port charges", charge_per: "Per container", lane: "Route", ship_stage: "Where it is now", transit_days: "Transit", days_to_arrive: "Days to go", mode: "Mode" };
  const aafShip = { ...page("aaf_ship", "Shipments & transit", [
    { id: "afs_n", type: "kpi", title: "Shipments", metric: cnt(TRK), good: "none", secondary: { metric: { agg: "distinct", field: "country", format: "integer", filter: TRK }, label: "countries" } },
    { id: "afs_units", type: "kpi", title: "Containers by sea", metric: shipped(TSEA), good: "none", secondary: { metric: shipped(TROAD), label: "trucks by road" } },
    { id: "afs_way", type: "kpi", title: "On the way now", metric: cnt(stage("On the way")), good: "none", onClick: { field: "ship_stage", op: "eq", value: "On the way" }, secondary: { metric: shipped(stage("On the way")), label: "containers and trucks" } },
    { id: "afs_late", type: "kpi", title: "ETA passed, still pending", metric: cnt(stage("ETA passed, still pending")), good: "down", onClick: { field: "ship_stage", op: "eq", value: "ETA passed, still pending" }, secondary: { metric: cnt(stage("In customs")), label: "in customs" } },
    { id: "afs_charge", type: "kpi", title: "Port charges, sea", metric: charges(TSEA), good: "none", secondary: { metric: { agg: "ratio", field: "port_charges", over: "ship_units", format: "currency", currency: CURRENCY, filter: TSEA }, label: "per container" } },
    { id: "afs_cards", type: "cards", title: "Usual transit", items: [
      { label: "Usual transit by sea", metric: usual(TSEA), caption: { metric: cnt(TSEA), label: "shipments, departure to ETA" }, color: "var(--c3)" },
      { label: "Usual transit by road", metric: usual(TROAD), caption: { metric: cnt(TROAD), label: "shipments, departure to ETA" }, color: "var(--c1)" },
      { label: "Belgium by sea", metric: usual(and(TSEA, BE)), caption: { metric: cnt(and(TSEA, BE)), label: "shipments" }, color: "#0891b2" },
      { label: "Belgium by road", metric: usual(and(TROAD, BE)), caption: { metric: cnt(and(TROAD, BE)), label: "shipments" }, color: "#0f766e" },
    ] },
    quarterBar("afs_q_sea", TSEA, "Sea transit by quarter", "Days from departure to ETA"), quarterBar("afs_q_road", TROAD, "Road transit by quarter", "Days from departure to ETA"),
    { type: "table", id: "afs_q_tbl", title: "Quarter by quarter", subtitle: `Average days from departure to ETA, sea and road apart. ${Q_RULE}`, bare: true, labels: { quarter: "Quarter", sea_n: "Sea shipments", sea_tt: "Sea average", road_n: "Road shipments", road_tt: "Road average", tr_fast: "Fastest", tr_slow: "Slowest" }, filter: and(TRK, HAS_TT), groupBy: "quarter", columns: ["quarter", "sea_n", "sea_tt", "road_n", "road_tt", "tr_fast", "tr_slow"], sort: { field: "quarter", dir: "asc" }, rowLabel: "quarters", pageSize: 12 },
    quarterCountries("afs_q_cty_sea", TSEA, "Sea transit by country", "Average days per quarter. Darker = longer. A dot = nothing sailed"), quarterCountries("afs_q_cty_road", TROAD, "Road transit by country", "Average days per quarter. Darker = longer"),
    { id: "afs_month", type: "bar", title: "Shipments by arrival month", subtitle: "By sea and by road", dimension: "month_label", metric: cnt(TRK), filter: TRK, stackBy: "mode", sort: "date", colorBy: "categorical", orientation: "vertical" },
    { id: "afs_where", type: "rings", title: "Where they are now", subtitle: "Typed status, with today's date", dimension: "ship_stage", metric: cnt(TRK), filter: TRK, topN: 5, colors: { Delivered: "var(--pos)", "On the way": "var(--c3)", "In customs": "var(--c5)", "ETA passed, still pending": "var(--warn-mark)" } },
    { type: "table", id: "afs_sea", title: "Transit by sea, by country", subtitle: "Days from departure to ETA", bare: true, labels: TL, filter: TSEA, groupBy: "country", columns: ["country", "shipments", "ship_units", "tt_avg", "tt_min", "tt_max"], sort: { field: "shipments", dir: "desc" }, rowLabel: "countries", pageSize: 20 },
    { id: "afs_road", type: "bar", title: "Transit by road, by country", subtitle: "Average days from departure to ETA", dimension: "country", metric: { agg: "avg", field: "transit_days", format: "days", filter: TROAD }, filter: TROAD, colorBy: "single", orientation: "horizontal", share: false },
    { type: "table", id: "afs_lines", title: "Shipping lines", subtitle: "Transit in days; port and destination charges in AED", bare: true, labels: TL, filter: TSEA, groupBy: "cur_agent", columns: ["cur_agent", "shipments", "ship_units", "tt_avg", "tt_min", "tt_max", "port_charges", "charge_per"], sort: { field: "ship_units", dir: "desc" }, rowLabel: "lines", pageSize: 20 },
    { type: "table", id: "afs_routes", title: "Every route", subtitle: "Loading port to final port, days from departure to ETA", bare: true, labels: { ...TL, ship_units: "Containers or trucks" }, filter: TRK, groupBy: "lane", columns: ["lane", "country", "mode", "shipments", "ship_units", "tt_avg", "tt_min", "tt_max"], sort: { field: "shipments", dir: "desc" }, rowLabel: "routes", pageSize: 40 },
    { type: "table", id: "afs_suppliers", title: "Suppliers", subtitle: "Shipments, containers and average transit", bare: true, labels: { ...TL, ship_units: "Containers or trucks", tt_avg: "Transit (days)" }, filter: TRK, groupBy: "partner", columns: ["partner", "shipments", "ship_units", "tt_avg"], sort: { field: "ship_units", dir: "desc" }, rowLabel: "suppliers", pageSize: 30 },
    { id: "afs_goods", type: "bar", title: "What is shipped", subtitle: "Containers and trucks by goods", dimension: "commodity", metric: shipped(TRK), filter: TRK, colorBy: "single", orientation: "horizontal", includeNull: true },
    { id: "afs_inco", type: "bar", title: "Who arranges the freight", subtitle: "Shipments by incoterm", dimension: "incoterms", metric: cnt(TRK), filter: TRK, colorBy: "single", orientation: "horizontal", includeNull: true },
    { type: "table", id: "afs_next", title: "Arriving next", subtitle: "Still on the way, nearest ETA first", bare: true, wrap: ["lane", "partner"], labels: TL, filter: stage("On the way"), columns: ["eta_revised", "days_to_arrive", "partner", "commodity", "ship_units", "mode", "cur_agent", "lane", "reference"], sort: { field: "eta_revised", dir: "asc" }, search: true, pageSize: 40, rowLabel: "shipments" },
    { type: "table", id: "afs_check", title: "To follow up", subtitle: "The ETA has passed but the status is still pending: chase it, or update the status in the sheet", bare: true, wrap: ["lane", "partner"], labels: TL, filter: stage("ETA passed, still pending"), columns: ["eta_revised", "days_late", "partner", "commodity", "ship_units", "mode", "cur_agent", "lane", "reference"], sort: { field: "eta_revised", dir: "asc" }, search: true, pageSize: 40, rowLabel: "shipments" },
    { type: "table", id: "afs_all", title: "All shipments", subtitle: "Every shipment on the list; transit in days", bare: true, wrap: ["lane", "partner", "reference"], labels: TL, filter: TRK, columns: ["reference", "partner", "ship_units", "mode", "cur_agent", "vessel", "lane", "ets", "eta_revised", "transit_days", "ship_stage"], sort: { field: "eta_revised", dir: "desc" }, statusField: "ship_stage", search: true, pageSize: 30, rowLabel: "shipments" },
  ], [
    { i: "afs_n", x: 0, y: 0, w: 2, h: 3 }, { i: "afs_units", x: 2, y: 0, w: 2, h: 3 }, { i: "afs_way", x: 4, y: 0, w: 2, h: 3 }, { i: "afs_late", x: 6, y: 0, w: 3, h: 3 }, { i: "afs_charge", x: 9, y: 0, w: 3, h: 3 },
    { i: "afs_cards", x: 0, y: 3, w: 12, h: 3 },
    { i: "afs_month", x: 0, y: 6, w: 7, h: 8 }, { i: "afs_where", x: 7, y: 6, w: 5, h: 8 },
    { i: "afs_sea", x: 0, y: 14, w: 7, h: 10 }, { i: "afs_road", x: 7, y: 14, w: 5, h: 10 },
    { i: "afs_lines", x: 0, y: 24, w: 12, h: 8 },
    { i: "afs_next", x: 0, y: 32, w: 12, h: 12 },
    { i: "afs_check", x: 0, y: 44, w: 12, h: 11 },
    { i: "afs_suppliers", x: 0, y: 55, w: 7, h: 13 }, { i: "afs_goods", x: 7, y: 55, w: 5, h: 8 }, { i: "afs_inco", x: 7, y: 63, w: 5, h: 5 },
    { i: "afs_routes", x: 0, y: 68, w: 12, h: 14 },
    { i: "afs_all", x: 0, y: 82, w: 12, h: 16 },
  ]), unit: AAFB_UNIT };
  aafShip.grid = withRow(withRow(aafShip.grid, 6, 7, [{ i: "afs_q_sea", x: 0, w: 6 }, { i: "afs_q_road", x: 6, w: 6 }]), 13, 5, [{ i: "afs_q_tbl", x: 0, w: 12 }]);
  aafShip.grid = withRow(aafShip.grid, 18, 10, [{ i: "afs_q_cty_sea", x: 0, w: 7 }, { i: "afs_q_cty_road", x: 7, w: 5 }]);

  const register = page("register", "Register", [
    { type: "table", id: "register", title: "All savings lines", filter: { field: "stream", op: "neq", value: STREAMS.track }, subtitle: "One line per truck, container or job; the Line column points back to the sheet and row", columns: ["line", "team", "stream", "date", "initiative", "port", "country", "partner", "reference", "unit_ref", "agent_change", "old_fee", "new_fee", "savings"], sort: { field: "date", dir: "desc" }, search: true, pageSize: 60 },
  ], [{ i: "register", x: 0, y: 0, w: 12, h: 18 }]);

  const quality = page("quality", "Data quality", [{ id: "quality", type: "quality", title: "Data quality" }], [{ i: "quality", x: 0, y: 0, w: 12, h: 16 }]);

  return {
    version: 1,
    dateField: "date",
    datePresets: false,
    filters: [
      { kind: "select", field: "month_label", label: "Month" },
      { kind: "select", field: "stream", label: "Stream" },
      { kind: "select", field: "initiative", label: "What changed" },
      { kind: "select", field: "agent_change", label: "Change" },
      { kind: "select", field: "port", label: "Port or border" },
      { kind: "select", field: "country", label: "Country" },
      { kind: "search", field: "reference", label: "Search" },
    ],
    pages: [overview, freight, { ...road, unit: AAFB_UNIT }, { ...sea, unit: AAFB_UNIT }, { ...other, unit: AAFB_UNIT }, aafShip, otherPage("aaf_other", AAFB_UNIT, ["#12965e", "#0891b2", "#e2701d", "#db2777", "#7c5cff"]), bmb, bmbImport, bmbShip, otherPage("bmb_other", BMB_UNIT, ["#e2701d", "#0891b2", "#0f766e", "#db2777", "#7c5cff"]), alfoah, ship, otherPage("alf_other", ALFOAH_UNIT, ["#7c5cff", "#0891b2", "#0f766e", "#e2701d", "#db2777"]), grandMills, otherPage("gm_other", GRAND_MILLS_UNIT, ["#0284c7", "#0f766e", "#e2701d", "#db2777", "#7c5cff"]), tie, register, quality],
    switcher: { field: "team", label: "Business unit", all: "Group", allColor: "#4f46e5", options: [{ value: AAFB_UNIT, color: "#12965e" }, { value: BMB_UNIT, color: "#e2701d" }, { value: ALFOAH_UNIT, color: "#7c5cff" }, { value: GRAND_MILLS_UNIT, color: "#0284c7" }] },
  } as Layout;
}
