import ExcelJS from "exceljs";
import type { AuxSheet, ColumnValue, Fix, ParsedSheet, RawCell } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";
import { BMB_UNIT, SHEET_RATE, type BmbResult, type BmbRow, type CostStatus } from "./bmb";

/**
 * The BMB savings template: the workbook BMB fills in and uploads, and the reader for it.
 *
 * Export freight is one row per BL (never one row per container with blanks under the BL, which is where the old sheet's
 * slips came from). The owner types what happened (BL, containers, budget per container, invoice amounts) and the
 * template works out the rest with formulas: insurance, budget, spend in USD, saving, saving per container, cost status.
 * Import savings are one row per shipment: what it cost before (or what was quoted) against what it costs now (or what
 * was paid).
 *
 * The dashboard never trusts the formulas: it redoes the same arithmetic from the typed cells, so a broken or overwritten
 * formula cannot change a figure. The workbook is built from the current dashboard data, so the file BMB downloads is
 * always their latest data, ready to add to.
 */

export const RATE = SHEET_RATE;
export const INSURANCE_RATE = 0.004;
export const DOCS_AED = 326;
export const BUDGETS: Record<string, number> = { "New York": 13967.6, "Montreal": 14200 };
export const IMPORT_STREAM = "Import savings";
export const SAVING_TYPES = ["Old vs new cost", "Quoted vs paid"] as const;
const STATUS: Record<"inv" | "agreed" | "none", CostStatus> = { inv: "Invoiced", agreed: "Agreed rate, not invoiced yet", none: "No cost recorded yet" };

/** One BL as BMB types it. */
export interface BmbBl {
  sheetRow?: number; date: number | null; eta: number | null; etaRevised?: number | null; arrival?: number | null; customer: string | null; destination: string | null; pol: string | null;
  carrier: string | null; forwarder: string | null; bl: string | null; booking: string | null; containers: number; containerNos: string[];
  product: string | null; bmbInvoice: string | null; cargoValue: number | null; invoiceNos: string | null; budgetPerContainer: number | null;
  carrierAed: number; noatumAed: number; docsAed: number; insured: boolean; insuranceAed: number | null; forwarderUsd: number; note: string | null;
}
/** One import shipment with a saving. */
export interface BmbImport {
  sheetRow?: number; date: number | null; type: string | null; ref: string | null; supplier: string | null; origin: string | null; port: string | null;
  mode: string | null; units: number | null; change: string | null; before: number | null; after: number | null; note: string | null;
  /** The shipment behind the saving, as the Export tab has it: what the cost is for, the line, the dates. */
  costType?: string | null; containerNos?: string | null; product?: string | null; pol?: string | null; carrier?: string | null;
  sailing?: number | null; eta?: number | null; arrival?: number | null;
}
export const COST_TYPES = ["Freight", "Clearance", "Transport", "Port charges", "Demurrage and detention", "Documents", "Other"] as const;

/** Transit as the template works it out: sailing → actual arrival, else revised ETA, else ETA; delay against the first ETA. */
export function transitOf(b: Pick<BmbBl, "date" | "eta" | "etaRevised" | "arrival">, now = Date.now()) {
  const arr = b.arrival ?? b.etaRevised ?? b.eta;
  const day = 86400000;
  const transit = b.date !== null && arr !== null ? Math.round((arr - b.date) / day) : null;
  const delay = b.eta !== null && arr !== null ? Math.round((arr - b.eta) / day) : null;
  const where = b.date === null ? null : b.arrival != null || (arr !== null && arr <= now) ? "Arrived" : b.date <= now ? "At sea" : "Not sailed yet";
  return { arrive: arr, transit, delay, where };
}

/** The arithmetic the template's formulas do, in one place for the builder (cached results) and the reader. */
export function blFigures(b: BmbBl) {
  const n = Math.max(1, b.containers || 1);
  const insurance = b.insuranceAed !== null ? b.insuranceAed : b.insured && b.cargoValue ? b.cargoValue * INSURANCE_RATE * RATE * n : 0;
  const hasCost = b.carrierAed > 0 || b.noatumAed > 0 || b.forwarderUsd > 0;
  const budget = b.budgetPerContainer ? b.budgetPerContainer * n : null;
  const spent = hasCost ? (b.carrierAed + b.noatumAed + b.docsAed + insurance) / RATE + b.forwarderUsd : null;
  const status: CostStatus = budget && hasCost ? (b.invoiceNos ? STATUS.inv : STATUS.agreed) : STATUS.none;
  const saving = status !== STATUS.none && budget !== null && spent !== null ? budget - spent : null;
  return { n, insurance, budget, spent, saving, perContainer: saving === null ? null : saving / n, savingAed: saving === null ? null : saving * RATE, status };
}

// ---------- reading ----------

const hk = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const num = (v: RawCell): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") { const t = v.replace(/[, ]/g, ""); if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t); }
  return null;
};
const text = (v: RawCell): string | null => {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  const t = cleanText(typeof v === "number" ? String(v) : v);
  return t && /[A-Za-z0-9]/.test(t) ? t : null;
};
const toMs = (v: RawCell): number | null => {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) { const t = Date.parse(v); return Number.isNaN(t) ? null : t; }
  if (typeof v === "number" && v > 20000 && v < 80000) return Math.round((v - 25569) * 86400000);
  return null;
};

/** Export columns, in order: [header, key, kind]. "in" = typed by BMB, "calc" = a formula. */
export const EXPORT_COLS = [
  ["Sailing date", "date", "in"], ["ETA", "eta", "in"], ["Revised ETA", "etaRevised", "in"], ["Actual arrival", "arrival", "in"],
  ["Transit (days)", "transit", "calc"], ["Delay (days)", "delay", "calc"], ["Where it is now", "whereNow", "calc"], ["Customer", "customer", "in"], ["Destination", "destination", "in"], ["Port of loading", "pol", "in"],
  ["Carrier", "carrier", "in"], ["Forwarder", "forwarder", "in"], ["BL number", "bl", "in"], ["Booking number", "booking", "in"],
  ["Containers", "containers", "in"], ["Container numbers", "containerNos", "in"], ["Product", "product", "in"], ["BMB invoice no.", "bmbInvoice", "in"],
  ["Cargo value per container (USD)", "cargoValue", "in"], ["Budget per container (USD)", "budgetPerContainer", "in"],
  ["Carrier invoices (AED)", "carrierAed", "in"], ["Noatum (AED)", "noatumAed", "in"], ["Documents (AED)", "docsAed", "in"], ["Insured", "insured", "in"],
  ["Forwarder invoice (USD)", "forwarderUsd", "in"], ["Freight invoice numbers", "invoiceNos", "in"],
  ["Insurance (AED)", "insurance", "calc"], ["Budget (USD)", "budget", "calc"], ["Spent (USD)", "spent", "calc"], ["Saving (USD)", "saving", "calc"],
  ["Saving per container (USD)", "perContainer", "calc"], ["Saving (AED)", "savingAed", "calc"], ["Cost status", "status", "calc"], ["Notes", "note", "in"],
] as const;
export const IMPORT_COLS = [
  ["Date", "date", "in"], ["Saving type", "type", "in"], ["Cost type", "costType", "in"], ["Shipment or BL", "ref", "in"], ["Container numbers", "containerNos", "in"],
  ["Supplier", "supplier", "in"], ["Product", "product", "in"], ["Origin country", "origin", "in"], ["Port of loading", "pol", "in"], ["Port of arrival", "port", "in"],
  ["Mode", "mode", "in"], ["Shipping line", "carrier", "in"], ["Containers or units", "units", "in"],
  ["Sailing date", "sailing", "in"], ["ETA", "eta", "in"], ["Actual arrival", "arrival", "in"], ["Transit (days)", "transit", "calc"], ["Delay (days)", "delay", "calc"], ["Where it is now", "whereNow", "calc"],
  ["What changed", "change", "in"], ["Before (AED)", "before", "in"], ["After (AED)", "after", "in"], ["Saving (AED)", "saving", "calc"], ["Notes", "note", "in"],
] as const;

const keysOf = (sheet: ParsedSheet) => new Map(sheet.headers.map((h) => [hk(h), h]));
export function isBmbTemplateExport(sheet: ParsedSheet): boolean {
  const k = keysOf(sheet);
  return k.has("bl number") && k.has("containers") && k.has("budget per container usd") && k.has("forwarder invoice usd");
}
export function isBmbTemplateImport(sheet: ParsedSheet): boolean {
  const k = keysOf(sheet);
  return k.has("saving type") && k.has("before aed") && k.has("after aed");
}
export const isBmbTemplateSheet = (s: ParsedSheet) => isBmbTemplateExport(s) || isBmbTemplateImport(s) || /^(start here|lists)$/i.test(s.name.trim());

function cellsBy(sheet: ParsedSheet, cols: readonly (readonly [string, string, string])[]) {
  const k = keysOf(sheet);
  return (r: { cells: Record<string, RawCell> }, key: string): RawCell => {
    const col = cols.find((c) => c[1] === key);
    const h = col ? k.get(hk(col[0])) : undefined;
    return h ? r.cells[h] ?? null : null;
  };
}
const splitContainers = (v: string | null) => (v ? v.split(/[\s,;/]+/).map((x) => x.trim().toUpperCase()).filter((x) => /[A-Z]{3,4}\d{5,8}/.test(x)) : []);
const yes = (v: RawCell) => /^(y|yes|true|1)$/i.test(String(v ?? "").trim());

export function readTemplateBls(sheet: ParsedSheet): BmbBl[] {
  const g = cellsBy(sheet, EXPORT_COLS);
  const out: BmbBl[] = [];
  for (const r of sheet.rows) {
    const bl = text(g(r, "bl")), booking = text(g(r, "booking")), nos = splitContainers(text(g(r, "containerNos")));
    const typedN = num(g(r, "containers"));
    // A row is a BL if it names one, a booking, a container or a customer with a container count.
    if (!bl && !booking && !nos.length && !(text(g(r, "customer")) && typedN)) continue;
    const insTyped = num(g(r, "insurance"));
    out.push({
      sheetRow: r.row, date: toMs(g(r, "date")), eta: toMs(g(r, "eta")), etaRevised: toMs(g(r, "etaRevised")), arrival: toMs(g(r, "arrival")), customer: text(g(r, "customer")), destination: text(g(r, "destination")), pol: text(g(r, "pol")),
      carrier: text(g(r, "carrier")), forwarder: (() => { const f = text(g(r, "forwarder")); return f && !/^none$/i.test(f) ? f : null; })(), bl, booking,
      containers: Math.max(1, Math.round(typedN ?? nos.length ?? 1) || 1), containerNos: nos, product: text(g(r, "product")), bmbInvoice: text(g(r, "bmbInvoice")),
      cargoValue: num(g(r, "cargoValue")), invoiceNos: text(g(r, "invoiceNos")), budgetPerContainer: num(g(r, "budgetPerContainer")),
      carrierAed: num(g(r, "carrierAed")) ?? 0, noatumAed: num(g(r, "noatumAed")) ?? 0, docsAed: num(g(r, "docsAed")) ?? 0, insured: yes(g(r, "insured")),
      // Insurance is worked out from the cargo value; a typed amount on a row marked not insured is kept as typed.
      insuranceAed: !yes(g(r, "insured")) && insTyped ? insTyped : null, forwarderUsd: num(g(r, "forwarderUsd")) ?? 0, note: text(g(r, "note")),
    });
  }
  return out;
}

export function readTemplateImports(sheet: ParsedSheet): BmbImport[] {
  const g = cellsBy(sheet, IMPORT_COLS);
  const out: BmbImport[] = [];
  for (const r of sheet.rows) {
    const before = num(g(r, "before")), after = num(g(r, "after"));
    if (before === null && after === null) continue;
    out.push({ sheetRow: r.row, date: toMs(g(r, "date")), type: text(g(r, "type")), ref: text(g(r, "ref")), supplier: text(g(r, "supplier")), origin: text(g(r, "origin")),
      port: text(g(r, "port")), mode: text(g(r, "mode")), units: num(g(r, "units")), change: text(g(r, "change")), before, after, note: text(g(r, "note")),
      costType: text(g(r, "costType")), containerNos: text(g(r, "containerNos")), product: text(g(r, "product")), pol: text(g(r, "pol")), carrier: text(g(r, "carrier")),
      sailing: toMs(g(r, "sailing")), eta: toMs(g(r, "eta")), arrival: toMs(g(r, "arrival")) });
  }
  return out;
}

const COUNTRY: [RegExp, string][] = [[/new york|usa|united states|america/i, "United States"], [/montreal|toronto|vancouver|canada/i, "Canada"]];
const country = (v: string | null) => (v ? COUNTRY.find(([re]) => re.test(v))?.[1] ?? v : null);
const usd = (n: number) => Math.round(n).toLocaleString("en-US");

/** Template BLs → the same one-line-per-container rows the old sheet gives, so the dashboard treats both alike. */
export function blsToResult(bls: BmbBl[], sheetName: string): BmbResult {
  const rows: BmbRow[] = [];
  const byStatus: BmbResult["byStatus"] = { "Invoiced": { containers: 0, saving: 0 }, "Agreed rate, not invoiced yet": { containers: 0, saving: 0 }, "No cost recorded yet": { containers: 0, saving: 0 } };
  let counted = 0;
  const usual = new Map<string, number>(Object.entries(BUDGETS));
  const seen = new Map<string, number>();
  for (const b of bls) {
    const f = blFigures(b);
    const notes: Omit<Fix, "row">[] = [];
    if (b.budgetPerContainer && b.destination) {
      const key = [...usual.keys()].find((k) => new RegExp(k, "i").test(b.destination!));
      const u = key ? usual.get(key)! : null;
      if (u && Math.abs(b.budgetPerContainer - u) > 1) notes.push({ field: "Budget", from: `${usd(b.budgetPerContainer)} USD per container`, to: "kept as typed", reason: `The usual ${key} budget is ${u.toLocaleString("en-US")} USD per container` });
    }
    if (b.containerNos.length && b.containerNos.length !== f.n) notes.push({ field: "Containers", from: `${b.containerNos.length} container numbers`, to: `${f.n} containers counted`, reason: "The number of containers and the container numbers listed differ; the typed number is used" });
    if (f.saving !== null) counted += f.saving;
    byStatus[f.status].containers += f.n;
    if (f.saving !== null) byStatus[f.status].saving += f.saving;
    const ref = b.bl ?? (b.booking ? `Booking ${b.booking}` : `No BL yet · Export row ${b.sheetRow ?? rows.length + 1}`);
    for (let i = 0; i < f.n; i++) {
      const c = b.containerNos[i] ?? null;
      let line = c ? `BMB-${c}` : `BMB-${b.bl ?? b.booking ?? `E${b.sheetRow ?? rows.length + 1}`}-${i + 1}`.replace(/\s+/g, "");
      const k = (seen.get(line) ?? 0) + 1; seen.set(line, k); if (k > 1) line = `${line} (${k})`;
      rows.push({
        sheetRow: b.sheetRow ?? 0, line, bl: ref, containers: f.n, container: c, customer: b.customer, goods: b.product, invoice: b.bmbInvoice, pol: b.pol,
        pod: b.destination, country: country(b.destination), carrier: b.carrier, forwarder: b.forwarder, date: b.date, dateSource: b.date ? "Sailing date" : "No date",
        eta: b.eta, etaRevised: b.etaRevised ?? null, arrival: b.arrival ?? null,
        budgetUsd: f.budget === null ? null : f.budget / f.n, spentUsd: f.spent === null ? null : f.spent / f.n, savingUsd: f.perContainer, status: f.status, notes: i === 0 ? notes : [],
      });
    }
  }
  return { rows, sheetName, sheetSaving: counted, counted, bls: bls.length, containers: rows.length, notes: [], byStatus };
}

// ---------- the inputs, kept with the upload so the template can be rebuilt ----------

const DATE_KEYS = new Set(["date", "eta", "etaRevised", "arrival", "sailing"]);
const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
export function inputAux(bls: BmbBl[], imports: BmbImport[]): AuxSheet {
  const rows: Record<string, ColumnValue>[] = [
    ...bls.map((b) => ({ unit: BMB_UNIT, kind: "export", ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "Yes" : "No") : DATE_KEYS.has(k) ? iso(v as number | null) : (v as ColumnValue) ?? null])) })),
    ...imports.map((m) => ({ unit: BMB_UNIT, kind: "import", ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, DATE_KEYS.has(k) ? iso(v as number | null) : (v as ColumnValue) ?? null])) })),
  ];
  return { id: "bmb_input", label: "BMB template inputs", columns: [{ id: "kind", label: "Kind", type: "string" }, { id: "bl", label: "BL", type: "string" }], rows };
}
export function fromInputAux(aux: AuxSheet | undefined): { bls: BmbBl[]; imports: BmbImport[] } {
  const rows = aux?.rows ?? [];
  const n = (v: ColumnValue) => (typeof v === "number" ? v : null), s = (v: ColumnValue) => (typeof v === "string" && v ? v : null), d = (v: ColumnValue) => (typeof v === "string" && v ? Date.parse(v) : null);
  return {
    bls: rows.filter((r) => r.kind === "export").map((r) => ({
      sheetRow: n(r.sheetRow) ?? undefined, date: d(r.date), eta: d(r.eta), etaRevised: d(r.etaRevised ?? null), arrival: d(r.arrival ?? null), customer: s(r.customer), destination: s(r.destination), pol: s(r.pol), carrier: s(r.carrier), forwarder: s(r.forwarder),
      bl: s(r.bl), booking: s(r.booking), containers: n(r.containers) ?? 1, containerNos: (s(r.containerNos) ?? "").split(/,\s*/).filter(Boolean), product: s(r.product), bmbInvoice: s(r.bmbInvoice),
      cargoValue: n(r.cargoValue), invoiceNos: s(r.invoiceNos), budgetPerContainer: n(r.budgetPerContainer), carrierAed: n(r.carrierAed) ?? 0, noatumAed: n(r.noatumAed) ?? 0, docsAed: n(r.docsAed) ?? 0,
      insured: r.insured === "Yes", insuranceAed: n(r.insuranceAed), forwarderUsd: n(r.forwarderUsd) ?? 0, note: s(r.note),
    })),
    imports: rows.filter((r) => r.kind === "import").map((r) => ({
      sheetRow: n(r.sheetRow) ?? undefined, date: d(r.date), type: s(r.type), ref: s(r.ref), supplier: s(r.supplier), origin: s(r.origin), port: s(r.port), mode: s(r.mode),
      units: n(r.units), change: s(r.change), before: n(r.before), after: n(r.after), note: s(r.note),
      costType: s(r.costType ?? null), containerNos: s(r.containerNos ?? null), product: s(r.product ?? null), pol: s(r.pol ?? null), carrier: s(r.carrier ?? null),
      sailing: d(r.sailing ?? null), eta: d(r.eta ?? null), arrival: d(r.arrival ?? null),
    })),
  };
}

// ---------- building the workbook ----------

const C = {
  ink: "FF1F2430", ink3: "FF6B7280", line: "FFE3E6EC", band: "FFF4F5F8", input: "FF1D4ED8", inputFill: "FFFFFFFF", calcFill: "FFF1F3F6",
  head: "FF1F2A44", headInk: "FFFFFFFF", orange: "FFE2701D", orangeSoft: "FFFDEBDD", green: "FF12965E", greenSoft: "FFE3F5EC", indigo: "FF4F46E5", indigoSoft: "FFEAE9FD", amberSoft: "FFFFF4D6", greySoft: "FFEEF0F3",
};
const FONT = "Arial";
const font = (o: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: FONT, size: 10, color: { argb: C.ink }, ...o });
const fill = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const thin = { style: "thin" as const, color: { argb: C.line } };
const box = { top: thin, left: thin, bottom: thin, right: thin };
const colL = (i: number) => { let s = "", n = i; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const excelDate = (t: number | null) => (t === null ? null : new Date(t));

const EXPORT_ROWS = 300, IMPORT_ROWS = 300, HEAD = 4;

/** Builds the template, filled with the BLs and import lines given (the dashboard's current BMB data). */
export async function buildBmbTemplate(bls: BmbBl[], imports: BmbImport[], opts: { dashboardUrl?: string; updated?: Date } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Reports and analytics"; wb.created = opts.updated ?? new Date();
  const start = wb.addWorksheet("Start here", { properties: { tabColor: { argb: C.indigo } }, views: [{ showGridLines: false }] });
  const exp = wb.addWorksheet("Export", { properties: { tabColor: { argb: C.orange } }, views: [{ state: "frozen", xSplit: 0, ySplit: HEAD, showGridLines: false }] });
  const imp = wb.addWorksheet("Import", { properties: { tabColor: { argb: C.green } }, views: [{ state: "frozen", xSplit: 0, ySplit: HEAD, showGridLines: false }] });
  const lists = wb.addWorksheet("Lists", { properties: { tabColor: { argb: "FF9CA3AF" } }, views: [{ showGridLines: false }] });

  // ----- Lists: settings and dropdown choices -----
  lists.columns = [{ width: 30 }, { width: 18 }, { width: 4 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 }];
  lists.getCell("A1").value = "Settings and dropdown lists"; lists.getCell("A1").font = font({ size: 14, bold: true });
  lists.getCell("A2").value = "Change a setting here and every formula follows. Add a new carrier, port or customer at the bottom of its list."; lists.getCell("A2").font = font({ color: { argb: C.ink3 } });
  const settings: [string, number, string, string][] = [
    ["Exchange rate (AED per USD)", RATE, "Rate", "0.000"], ["Insurance (% of cargo value)", INSURANCE_RATE, "InsuranceRate", "0.0%"], ["Documents charge per BL (AED)", DOCS_AED, "DocsCharge", "#,##0"],
    ["Budget per container, New York (USD)", BUDGETS["New York"], "BudgetNewYork", "#,##0.00"], ["Budget per container, Montreal (USD)", BUDGETS["Montreal"], "BudgetMontreal", "#,##0.00"],
  ];
  lists.getCell("A4").value = "Setting"; lists.getCell("B4").value = "Value";
  ["A4", "B4"].forEach((a) => { lists.getCell(a).font = font({ bold: true, color: { argb: C.headInk } }); lists.getCell(a).fill = fill(C.head); });
  settings.forEach(([label, v, name, fmt], i) => {
    const r = 5 + i;
    lists.getCell(`A${r}`).value = label; lists.getCell(`A${r}`).font = font();
    const c = lists.getCell(`B${r}`); c.value = v; c.numFmt = fmt; c.font = font({ color: { argb: C.input }, bold: true }); c.border = box;
    wb.definedNames.add(`Lists!$B$${r}`, name);
  });
  const dests = ["New York", "Montreal"];
  const choice: Record<string, string[]> = {
    Customers: ["BMB America", "BMB Canada"], Destinations: dests, Ports: ["Fujairah", "Mersin", "Jebel Ali", "Khalifa Port"],
    Carriers: ["CMA CGM", "Hapag-Lloyd", "Turkon", "MSC", "Maersk"], Forwarders: ["Noatum", "Barsan", "None"], YesNo: ["Yes", "No"],
    SavingTypes: [...SAVING_TYPES], Modes: ["Sea", "Air", "Road"], CostTypes: [...COST_TYPES],
  };
  // Destinations column also lists each budget so a new lane only needs one row here.
  Object.entries(choice).forEach(([name, vals], i) => {
    const col = colL(4 + i);
    const h = lists.getCell(`${col}4`); h.value = name.replace(/([a-z])([A-Z])/g, "$1 $2"); h.font = font({ bold: true, color: { argb: C.headInk } }); h.fill = fill(C.head);
    const extra = new Set<string>();
    if (name === "Customers") bls.forEach((b) => b.customer && extra.add(b.customer));
    if (name === "Ports") bls.forEach((b) => b.pol && extra.add(b.pol));
    if (name === "Carriers") bls.forEach((b) => b.carrier && extra.add(b.carrier));
    if (name === "Forwarders") bls.forEach((b) => b.forwarder && extra.add(b.forwarder));
    if (name === "Destinations") bls.forEach((b) => b.destination && extra.add(b.destination));
    const all = [...vals, ...[...extra].filter((x) => !vals.some((v) => v.toLowerCase() === x.toLowerCase()))];
    for (let k = 0; k < 30; k++) { const c = lists.getCell(`${col}${5 + k}`); c.value = all[k] ?? null; c.font = font({ color: { argb: C.input } }); c.border = box; }
    wb.definedNames.add(`Lists!$${col}$5:$${col}$34`, name);
  });

  // ----- Export -----
  const ec = EXPORT_COLS;
  const E: Record<string, string> = {}; ec.forEach((c, i) => { E[c[1]] = colL(i + 1); });
  const widths: Record<string, number> = { date: 12, eta: 12, etaRevised: 12, arrival: 12, transit: 10, delay: 10, whereNow: 15, customer: 15, destination: 13, pol: 13, carrier: 13, forwarder: 12, bl: 18, booking: 16, containers: 11, containerNos: 34, product: 30, bmbInvoice: 13, cargoValue: 14, budgetPerContainer: 14, carrierAed: 14, noatumAed: 13, docsAed: 12, insured: 9, forwarderUsd: 14, invoiceNos: 24, insurance: 13, budget: 14, spent: 14, saving: 14, perContainer: 14, savingAed: 14, status: 28, note: 40 };
  exp.columns = ec.map((c) => ({ width: widths[c[1]] ?? 14 }));
  exp.mergeCells(`A1:${colL(ec.length)}1`);
  exp.getCell("A1").value = "BMB export freight savings  ·  one row per BL";
  exp.getCell("A1").font = font({ size: 15, bold: true, color: { argb: C.headInk } }); exp.getCell("A1").fill = fill(C.orange); exp.getRow(1).height = 30;
  exp.getCell("A1").alignment = { vertical: "middle", indent: 1 };
  exp.mergeCells(`A2:${colL(ec.length)}2`);
  exp.getCell("A2").value = "One row per BL. Type in the white cells (blue text): navy headers = the shipment, purple = the budget, brown = what was spent. Dark grey headers work themselves out, do not type in them. List all containers of the BL in one cell, separated by commas.";
  exp.getCell("A2").font = font({ color: { argb: C.ink3 }, italic: true }); exp.getRow(2).height = 20; exp.getCell("A2").alignment = { vertical: "middle", indent: 1 };
  exp.getRow(3).height = 6;
  ec.forEach((c, i) => {
    const cell = exp.getCell(HEAD, i + 1);
    // Header colours group the columns: shipment, budget, what was spent, worked out for you.
    const group = c[2] === "calc" ? "FF4B5563" : ["budgetPerContainer"].includes(c[1]) ? C.indigo : ["carrierAed", "noatumAed", "docsAed", "insured", "forwarderUsd", "invoiceNos"].includes(c[1]) ? "FFB45309" : c[1] === "note" ? "FF6B7280" : C.head;
    cell.value = c[0]; cell.font = font({ bold: true, color: { argb: C.headInk } }); cell.fill = fill(group);
    cell.alignment = { wrapText: true, vertical: "middle", horizontal: "center" }; cell.border = box;
  });
  exp.getRow(HEAD).height = 42;
  exp.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: HEAD, column: ec.length } };
  const r0 = HEAD + 1;
  for (let i = 0; i < EXPORT_ROWS; i++) {
    const r = r0 + i, b = bls[i];
    const f = b ? blFigures(b) : null;
    const set = (key: string, value: ExcelJS.CellValue, fmt?: string) => { const c = exp.getCell(`${E[key]}${r}`); c.value = value; if (fmt) c.numFmt = fmt; };
    if (b) {
      set("date", excelDate(b.date), "dd mmm yyyy"); set("eta", excelDate(b.eta), "dd mmm yyyy");
      set("etaRevised", excelDate(b.etaRevised ?? null), "dd mmm yyyy"); set("arrival", excelDate(b.arrival ?? null), "dd mmm yyyy"); set("customer", b.customer); set("destination", b.destination); set("pol", b.pol);
      set("carrier", b.carrier); set("forwarder", b.forwarder ?? "None"); set("bl", b.bl); set("booking", b.booking); set("containers", b.containers, "0");
      set("containerNos", b.containerNos.join(", ") || null); set("product", b.product); set("bmbInvoice", b.bmbInvoice); set("cargoValue", b.cargoValue, "#,##0.00");
      const usual = b.destination ? BUDGETS[b.destination.trim()] : undefined;
      // The usual budget comes from Lists; a different typed budget stays typed (and is flagged on the dashboard).
      if (b.budgetPerContainer !== null && usual !== undefined && Math.abs(b.budgetPerContainer - usual) < 0.01) set("budgetPerContainer", { formula: `IF(${E.destination}${r}="Montreal",BudgetMontreal,IF(${E.destination}${r}="New York",BudgetNewYork,""))`, result: usual }, "#,##0.00");
      else set("budgetPerContainer", b.budgetPerContainer, "#,##0.00");
      set("carrierAed", b.carrierAed || null, "#,##0.00"); set("noatumAed", b.noatumAed || null, "#,##0.00"); set("docsAed", b.docsAed || null, "#,##0");
      set("insured", b.insured ? "Yes" : "No"); set("forwarderUsd", b.forwarderUsd || null, "#,##0.00"); set("invoiceNos", b.invoiceNos); set("note", b.note);
    }
    // Formulas on every row, so a new BL only needs its blue cells typed.
    const L = E;
    const ins = `IF(${L.insured}${r}="Yes",N(${L.cargoValue}${r})*InsuranceRate*Rate*N(${L.containers}${r}),0)`;
    const cost = `N(${L.carrierAed}${r})+N(${L.noatumAed}${r})+N(${L.forwarderUsd}${r})`;
    const blank = `${L.bl}${r}&${L.booking}${r}&${L.containerNos}${r}=""`;
    // Transit: from the sailing date to the actual arrival, else the revised ETA, else the ETA.
    const arr = `IF(${L.arrival}${r}<>"",${L.arrival}${r},IF(${L.etaRevised}${r}<>"",${L.etaRevised}${r},${L.eta}${r}))`;
    const t = b ? transitOf(b) : null;
    set("transit", { formula: `IF(OR(${L.date}${r}="",${arr}=""),"",${arr}-${L.date}${r})`, result: t?.transit ?? "" }, "0");
    set("delay", { formula: `IF(OR(${L.eta}${r}="",${arr}=""),"",${arr}-${L.eta}${r})`, result: t?.delay ?? "" }, "0;[Red]-0");
    set("whereNow", { formula: `IF(${L.date}${r}="","",IF(${L.arrival}${r}<>"","Arrived",IF(AND(${arr}<>"",${arr}<=TODAY()),"Arrived",IF(${L.date}${r}<=TODAY(),"At sea","Not sailed yet"))))`, result: t?.where ?? "" });
    set("insurance", { formula: `IF(${blank},"",${ins})`, result: f ? f.insurance : "" }, "#,##0.00");
    set("budget", { formula: `IF(${blank},"",N(${L.budgetPerContainer}${r})*N(${L.containers}${r}))`, result: f ? f.budget ?? 0 : "" }, "#,##0.00");
    set("spent", { formula: `IF(OR(${blank},${cost}=0),"",(N(${L.carrierAed}${r})+N(${L.noatumAed}${r})+N(${L.docsAed}${r})+N(${L.insurance}${r}))/Rate+N(${L.forwarderUsd}${r}))`, result: f?.spent ?? "" }, "#,##0.00");
    set("status", { formula: `IF(${blank},"",IF(OR(${cost}=0,N(${L.budgetPerContainer}${r})=0),"No cost recorded yet",IF(${L.invoiceNos}${r}<>"","Invoiced","Agreed rate, not invoiced yet")))`, result: f ? f.status : "" });
    set("saving", { formula: `IF(OR(${L.status}${r}="",${L.status}${r}="No cost recorded yet"),"",${L.budget}${r}-${L.spent}${r})`, result: f?.saving ?? "" }, "#,##0.00;[Red]-#,##0.00");
    set("perContainer", { formula: `IF(${L.saving}${r}="","",${L.saving}${r}/N(${L.containers}${r}))`, result: f?.perContainer ?? "" }, "#,##0.00;[Red]-#,##0.00");
    set("savingAed", { formula: `IF(${L.saving}${r}="","",${L.saving}${r}*Rate)`, result: f?.savingAed ?? "" }, "#,##0;[Red]-#,##0");
    ec.forEach((c, k) => {
      const cell = exp.getCell(r, k + 1);
      const calc = c[2] === "calc";
      cell.font = font(calc ? { bold: c[1] === "saving" } : { color: { argb: C.input } });
      cell.fill = fill(calc ? C.calcFill : i % 2 ? "FFFBFBFD" : C.inputFill);
      cell.border = box;
      if (c[1] === "containerNos" || c[1] === "note" || c[1] === "product") cell.alignment = { wrapText: true, vertical: "top" };
      else cell.alignment = { vertical: "top" };
    });
  }
  const last = r0 + EXPORT_ROWS - 1;
  const dv = (ws: ExcelJS.Worksheet, col: string, lastRow: number, v: ExcelJS.DataValidation) => (ws as unknown as { dataValidations: { add: (ref: string, v: ExcelJS.DataValidation) => void } }).dataValidations.add(`${col}${r0}:${col}${lastRow}`, v);
  const list = (name: string, title: string): ExcelJS.DataValidation => ({ type: "list", allowBlank: true, formulae: [name], showErrorMessage: false, promptTitle: title, prompt: "Pick from the list (add new names on the Lists tab)", showInputMessage: true });
  dv(exp, E.customer, last, list("Customers", "Customer")); dv(exp, E.destination, last, list("Destinations", "Destination")); dv(exp, E.pol, last, list("Ports", "Port of loading"));
  dv(exp, E.carrier, last, list("Carriers", "Carrier")); dv(exp, E.forwarder, last, list("Forwarders", "Forwarder")); dv(exp, E.insured, last, list("YesNo", "Insured"));
  const date = (title: string): ExcelJS.DataValidation => ({ type: "date", operator: "between", allowBlank: true, formulae: [new Date(Date.UTC(2024, 0, 1)), new Date(Date.UTC(2032, 11, 31))], showErrorMessage: true, errorTitle: "Date", error: "Type a date, for example 25/07/2026", promptTitle: title, prompt: "Day / month / year", showInputMessage: true });
  dv(exp, E.date, last, date("Sailing date")); dv(exp, E.eta, last, date("ETA"));
  dv(exp, E.etaRevised, last, { ...date("Revised ETA"), prompt: "Only when the carrier moves the arrival date" });
  dv(exp, E.arrival, last, { ...date("Actual arrival"), prompt: "The day the container arrived (leave empty until then)" });
  const whole = (title: string, prompt: string): ExcelJS.DataValidation => ({ type: "whole", operator: "between", allowBlank: true, formulae: [1, 200], showErrorMessage: true, errorTitle: title, error: "A whole number of containers", promptTitle: title, prompt, showInputMessage: true });
  dv(exp, E.containers, last, whole("Containers", "How many containers on this BL"));
  const money = (title: string, prompt: string): ExcelJS.DataValidation => ({ type: "decimal", operator: "greaterThanOrEqual", allowBlank: true, formulae: [0], showErrorMessage: true, errorTitle: title, error: "An amount, numbers only", promptTitle: title, prompt, showInputMessage: true });
  dv(exp, E.carrierAed, last, money("Carrier invoices", "All CMA CGM / Hapag / Turkon invoices for this BL added together, in AED"));
  dv(exp, E.noatumAed, last, money("Noatum", "Noatum amount without VAT, in AED"));
  dv(exp, E.docsAed, last, money("Documents", "Documents charge for this BL, in AED (usually 326)"));
  dv(exp, E.forwarderUsd, last, money("Forwarder invoice", "Barsan (or other forwarder) invoice, in USD"));
  dv(exp, E.budgetPerContainer, last, money("Budget per container", "Filled in from the Lists tab for New York and Montreal; type a number only if this BL has another approved budget"));
  dv(exp, E.cargoValue, last, money("Cargo value", "Customer invoice value per container, USD (used for insurance)"));
  exp.addConditionalFormatting({ ref: `${E.saving}${r0}:${E.saving}${last}`, rules: [{ type: "dataBar", priority: 1, cfvo: [{ type: "num", value: 0 }, { type: "max" }], color: { argb: "FF7FD1A8" } } as unknown as ExcelJS.ConditionalFormattingRule] });
  exp.addConditionalFormatting({ ref: `${E.status}${r0}:${E.status}${last}`, rules: [
    { type: "containsText", operator: "containsText", text: "Invoiced", priority: 2, style: { font: { color: { argb: C.green }, bold: true } } } as ExcelJS.ConditionalFormattingRule,
    { type: "containsText", operator: "containsText", text: "Agreed", priority: 3, style: { font: { color: { argb: "FFB45309" }, bold: true } } } as ExcelJS.ConditionalFormattingRule,
    { type: "containsText", operator: "containsText", text: "No cost", priority: 4, style: { font: { color: { argb: C.ink3 } } } } as ExcelJS.ConditionalFormattingRule,
  ] });

  // ----- Import -----
  const ic = IMPORT_COLS;
  const I: Record<string, string> = {}; ic.forEach((c, i) => { I[c[1]] = colL(i + 1); });
  const iw: Record<string, number> = { date: 12, type: 18, costType: 16, ref: 20, containerNos: 30, supplier: 22, product: 24, origin: 15, pol: 15, port: 15, mode: 9, carrier: 14, units: 11, sailing: 12, eta: 12, arrival: 12, transit: 10, delay: 10, whereNow: 15, change: 34, before: 14, after: 14, saving: 14, note: 40 };
  imp.columns = ic.map((c) => ({ width: iw[c[1]] ?? 14 }));
  imp.mergeCells(`A1:${colL(ic.length)}1`);
  imp.getCell("A1").value = "BMB import savings  ·  one row per shipment"; imp.getCell("A1").font = font({ size: 15, bold: true, color: { argb: C.headInk } }); imp.getCell("A1").fill = fill(C.green); imp.getRow(1).height = 30;
  imp.getCell("A1").alignment = { vertical: "middle", indent: 1 };
  imp.mergeCells(`A2:${colL(ic.length)}2`);
  imp.getCell("A2").value = "Pick the saving type: \"Old vs new cost\" (the same work cost more before) or \"Quoted vs paid\" (paid less than quoted). Before and after are in AED; the saving works itself out. Navy headers = the shipment, teal = its dates (optional, they give the transit time), brown = the money, dark grey works itself out.";
  imp.getCell("A2").font = font({ color: { argb: C.ink3 }, italic: true }); imp.getRow(2).height = 20; imp.getCell("A2").alignment = { vertical: "middle", indent: 1, wrapText: true };
  imp.getRow(3).height = 6;
  ic.forEach((c, i) => { const cell = imp.getCell(HEAD, i + 1); cell.value = c[0]; cell.font = font({ bold: true, color: { argb: C.headInk } }); cell.fill = fill(c[2] === "calc" ? "FF4B5563" : ["before", "after"].includes(c[1]) ? "FFB45309" : ["sailing", "eta", "arrival"].includes(c[1]) ? "FF0F766E" : c[1] === "note" ? "FF6B7280" : C.head); cell.alignment = { wrapText: true, vertical: "middle", horizontal: "center" }; cell.border = box; });
  imp.getRow(HEAD).height = 34;
  imp.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: HEAD, column: ic.length } };
  for (let i = 0; i < IMPORT_ROWS; i++) {
    const r = r0 + i, m = imports[i];
    const set = (key: string, value: ExcelJS.CellValue, fmt?: string) => { const c = imp.getCell(`${I[key]}${r}`); c.value = value; if (fmt) c.numFmt = fmt; };
    if (m) {
      set("date", excelDate(m.date), "dd mmm yyyy"); set("type", m.type); set("ref", m.ref); set("supplier", m.supplier); set("origin", m.origin); set("port", m.port); set("mode", m.mode);
      set("costType", m.costType ?? null); set("containerNos", m.containerNos ?? null); set("product", m.product ?? null); set("pol", m.pol ?? null); set("carrier", m.carrier ?? null);
      set("sailing", excelDate(m.sailing ?? null), "dd mmm yyyy"); set("eta", excelDate(m.eta ?? null), "dd mmm yyyy"); set("arrival", excelDate(m.arrival ?? null), "dd mmm yyyy");
      set("units", m.units, "0"); set("change", m.change); set("before", m.before, "#,##0.00"); set("after", m.after, "#,##0.00"); set("note", m.note);
    }
    {
      // Transit as on the Export tab: sailing → actual arrival, else ETA; delay against the ETA.
      const t = m && m.sailing != null ? transitOf({ date: m.sailing, eta: m.eta ?? null, etaRevised: null, arrival: m.arrival ?? null }) : null;
      const arr = `IF(${I.arrival}${r}<>"",${I.arrival}${r},${I.eta}${r})`;
      set("transit", { formula: `IF(OR(${I.sailing}${r}="",${arr}=""),"",${arr}-${I.sailing}${r})`, result: t?.transit ?? "" }, "0");
      set("delay", { formula: `IF(OR(${I.eta}${r}="",${I.arrival}${r}=""),"",${I.arrival}${r}-${I.eta}${r})`, result: m && m.eta != null && m.arrival != null ? Math.round((m.arrival - m.eta) / 86400000) : "" }, "0;[Red]-0");
      set("whereNow", { formula: `IF(${I.sailing}${r}="","",IF(${I.arrival}${r}<>"","Arrived",IF(AND(${arr}<>"",${arr}<=TODAY()),"Arrived",IF(${I.sailing}${r}<=TODAY(),"On the way","Not sailed yet"))))`, result: t?.where === "At sea" ? "On the way" : t?.where ?? "" });
    }
    set("saving", { formula: `IF(AND(${I.before}${r}="",${I.after}${r}=""),"",N(${I.before}${r})-N(${I.after}${r}))`, result: m && (m.before !== null || m.after !== null) ? (m.before ?? 0) - (m.after ?? 0) : "" }, "#,##0.00;[Red]-#,##0.00");
    ic.forEach((c, k) => { const cell = imp.getCell(r, k + 1); const calc = c[2] === "calc"; cell.font = font(calc ? { bold: true } : { color: { argb: C.input } }); cell.fill = fill(calc ? C.calcFill : i % 2 ? "FFFBFBFD" : C.inputFill); cell.border = box; cell.alignment = { vertical: "top", wrapText: ["change", "note", "containerNos"].includes(c[1]) }; });
  }
  const ilast = r0 + IMPORT_ROWS - 1;
  dv(imp, I.type, ilast, list("SavingTypes", "Saving type")); dv(imp, I.mode, ilast, list("Modes", "Mode")); dv(imp, I.port, ilast, list("Ports", "Port"));
  dv(imp, I.date, ilast, date("Date")); dv(imp, I.sailing, ilast, date("Sailing date")); dv(imp, I.eta, ilast, date("ETA")); dv(imp, I.arrival, ilast, date("Actual arrival"));
  dv(imp, I.costType, ilast, list("CostTypes", "Cost type")); dv(imp, I.carrier, ilast, list("Carriers", "Shipping line")); dv(imp, I.pol, ilast, list("Ports", "Port of loading"));
  dv(imp, I.before, ilast, money("Before", "Old vs new cost: what it cost before. Quoted vs paid: the quote. AED."));
  dv(imp, I.after, ilast, money("After", "Old vs new cost: what it costs now. Quoted vs paid: what was paid. AED."));
  imp.addConditionalFormatting({ ref: `${I.saving}${r0}:${I.saving}${ilast}`, rules: [{ type: "dataBar", priority: 1, cfvo: [{ type: "num", value: 0 }, { type: "max" }], color: { argb: "FF7FD1A8" } } as unknown as ExcelJS.ConditionalFormattingRule] });

  // ----- Start here: what to do, and the dashboard in miniature -----
  start.columns = [{ width: 3 }, { width: 24 }, { width: 19 }, { width: 19 }, { width: 19 }, { width: 19 }, { width: 22 }];
  start.mergeCells("B2:G2"); start.getCell("B2").value = "BMB savings";
  start.getCell("B2").font = font({ size: 22, bold: true, color: { argb: C.headInk } }); start.getCell("B2").fill = fill(C.orange); start.getRow(2).height = 40; start.getCell("B2").alignment = { vertical: "middle", indent: 1 };
  start.mergeCells("B3:G3"); start.getCell("B3").value = `The sheet behind the BMB part of the savings dashboard. Updated ${(opts.updated ?? new Date()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dubai" })}.`;
  start.getCell("B3").font = font({ color: { argb: C.ink3 } }); start.getRow(3).height = 20; start.getCell("B3").alignment = { vertical: "middle", indent: 1 };

  // KPI cards (formulas so they move as rows are added).
  const ex = (k: string) => `Export!$${E[k]}$${r0}:$${E[k]}$${last}`, im = (k: string) => `Import!$${I[k]}$${r0}:$${I[k]}$${ilast}`;
  const totals = {
    exportUsd: bls.reduce((a, b) => a + (blFigures(b).saving ?? 0), 0), importAed: imports.reduce((a, m) => a + ((m.before ?? 0) - (m.after ?? 0)), 0),
    containers: bls.reduce((a, b) => a + (b.bl || b.booking || b.containerNos.length ? b.containers : 0), 0), bls: bls.length,
  };
  const groupUsd = totals.exportUsd + totals.importAed / RATE;
  const card = (col1: string, col2: string, label: string, formula: string, result: number, fmt: string, bg: string, accent: string) => {
    start.mergeCells(`${col1}14:${col2}14`); start.mergeCells(`${col1}15:${col2}15`);
    const l = start.getCell(`${col1}14`); l.value = label; l.font = font({ bold: true, size: 9, color: { argb: accent } }); l.fill = fill(bg); l.alignment = { indent: 1, vertical: "bottom" };
    const v = start.getCell(`${col1}15`); v.value = { formula, result }; v.numFmt = fmt; v.font = font({ bold: true, size: 18, color: { argb: C.ink } }); v.fill = fill(bg); v.alignment = { horizontal: "left", indent: 1, vertical: "middle" };
  };
  start.getRow(14).height = 18; start.getRow(15).height = 34;
  card("B", "C", "TOTAL SAVING (AED)", `SUM(${ex("savingAed")})+SUM(${im("saving")})`, totals.exportUsd * RATE + totals.importAed, "#,##0", C.indigoSoft, C.indigo);
  card("D", "E", "EXPORT SAVING (USD)", `SUM(${ex("saving")})`, totals.exportUsd, "#,##0", C.orangeSoft, C.orange);
  card("F", "G", "IMPORT SAVING (AED)", `SUM(${im("saving")})`, totals.importAed, "#,##0", C.greenSoft, C.green);
  const small: [string, string, string, number, string][] = [
    ["B", "Shipments (BLs)", `SUMPRODUCT(--(LEN(${ex("bl")}&${ex("booking")}&${ex("containerNos")})>0))`, bls.length, "0"],
    ["C", "Containers", `SUM(${ex("containers")})`, bls.reduce((a, b) => a + b.containers, 0), "0"],
    ["D", "Invoiced", `COUNTIF(${ex("status")},"Invoiced")`, bls.filter((b) => blFigures(b).status === "Invoiced").length, "0 \"BLs\""],
    ["E", "Agreed, not invoiced", `COUNTIF(${ex("status")},"Agreed*")`, bls.filter((b) => blFigures(b).status.startsWith("Agreed")).length, "0 \"BLs\""],
    ["F", "No cost yet", `COUNTIF(${ex("status")},"No cost*")`, bls.filter((b) => blFigures(b).status.startsWith("No cost")).length, "0 \"BLs\""],
    ["G", "Saving per container (USD)", `IFERROR(SUM(${ex("saving")})/SUMIFS(${ex("containers")},${ex("saving")},"<>"),0)`, (() => { const c = bls.filter((b) => blFigures(b).saving !== null).reduce((a, b) => a + b.containers, 0); return c ? totals.exportUsd / c : 0; })(), "#,##0"],
  ];
  for (const [col, label, formula, result, fmt] of small) {
    const l = start.getCell(`${col}17`); l.value = label; l.font = font({ size: 9, color: { argb: C.ink3 } }); l.alignment = { indent: 1 }; l.border = { top: thin };
    const v = start.getCell(`${col}18`); v.value = { formula, result }; v.numFmt = fmt; v.font = font({ size: 13, bold: true }); v.alignment = { horizontal: "left", indent: 1 };
  }
  void groupUsd;

  // Month table with bars, like the dashboard's monthly chart.
  start.getCell("B20").value = "Savings by month"; start.getCell("B20").font = font({ size: 12, bold: true });
  ["Month", "Export (USD)", "Export (AED)", "Import (AED)", "Total (AED)", "BLs sailed"].forEach((h, i) => {
    const c = start.getCell(21, 2 + i); c.value = h; c.font = font({ bold: true, color: { argb: C.headInk }, size: 9 }); c.fill = fill(C.head); c.alignment = { horizontal: i ? "right" : "left", indent: 1 };
  });
  const months: number[] = [];
  const allDates = [...bls.map((b) => b.date), ...imports.map((m) => m.date)].filter((t): t is number => t !== null);
  const first = allDates.length ? Math.min(...allDates) : Date.now();
  const fy = new Date(first).getUTCFullYear(), fm = new Date(first).getUTCMonth();
  for (let k = 0; k < 15; k++) months.push(Date.UTC(fy, fm + k, 1));
  months.forEach((m, k) => {
    const r = 22 + k, nextM = Date.UTC(new Date(m).getUTCFullYear(), new Date(m).getUTCMonth() + 1, 1);
    const inM = (t: number | null) => t !== null && t >= m && t < nextM;
    const eUsd = bls.filter((b) => inM(b.date)).reduce((a, b) => a + (blFigures(b).saving ?? 0), 0);
    const iAed = imports.filter((x) => inM(x.date)).reduce((a, x) => a + ((x.before ?? 0) - (x.after ?? 0)), 0);
    const crit = (rng: string) => `${rng},">="&$B${r},${rng},"<"&EDATE($B${r},1)`;
    const mc = start.getCell(`B${r}`); mc.value = new Date(m); mc.numFmt = "mmm yyyy"; mc.font = font({ bold: true }); mc.alignment = { horizontal: "left", indent: 1 };
    const put = (col: string, formula: string, result: number, fmt: string) => { const c = start.getCell(`${col}${r}`); c.value = { formula, result }; c.numFmt = fmt; c.font = font(); };
    put("C", `SUMIFS(${ex("saving")},${crit(ex("date"))})`, eUsd, "#,##0;-#,##0;\"–\"");
    put("D", `C${r}*Rate`, eUsd * RATE, "#,##0;-#,##0;\"–\"");
    put("E", `SUMIFS(${im("saving")},${crit(im("date"))})`, iAed, "#,##0;-#,##0;\"–\"");
    put("F", `D${r}+E${r}`, eUsd * RATE + iAed, "#,##0;-#,##0;\"–\"");
    put("G", `COUNTIFS(${crit(ex("date"))},${ex("bl")},"<>")`, bls.filter((b) => inM(b.date) && b.bl).length, "0;-0;\"–\"");
    for (let cI = 2; cI <= 7; cI++) start.getCell(r, cI).border = { bottom: thin };
  });
  start.addConditionalFormatting({ ref: `F22:F${21 + months.length}`, rules: [{ type: "dataBar", priority: 1, cfvo: [{ type: "num", value: 0 }, { type: "max" }], color: { argb: "FF8B85F0" } } as unknown as ExcelJS.ConditionalFormattingRule] });

  // How to update: numbered steps at the top.
  const steps: [string, string][] = [
    ["1. Export tab", "Add one row per BL: sailing date, ETA, customer, destination, BL, how many containers and their numbers (separated by commas)."],
    ["Arrival dates", "Revised ETA: type it only when the carrier moves the date. Actual arrival: type it when the container lands. Transit, delay and where it is now then work themselves out."],
    ["2. Budget", "Fills itself for New York and Montreal from the Lists tab. Type a number only if this BL has another approved budget."],
    ["3. Costs", "Carrier invoices and Noatum in AED (without VAT), the documents charge, Insured Yes/No, and the forwarder (Barsan) invoice in USD. Add the invoice numbers once invoiced."],
    ["4. Import tab", "One row per shipment with a saving: pick the saving type and what the cost is for, then type before and after in AED. Shipping line, sailing date, ETA and actual arrival are optional; with them the dashboard shows the transit time."],
    ["5. Upload", "On the dashboard press Update data and choose this file. Only BMB is replaced; Al Ain Food stays as it is."],
    ["Good to know", "White cells with blue text = you type; grey cells work themselves out. The dashboard checks every figure again from what you typed, so keep the headers as they are."],
  ];
  start.getCell("B5").value = "How to update"; start.getCell("B5").font = font({ size: 12, bold: true });
  steps.forEach(([h, txt], i) => {
    const r = 6 + i;
    const hc = start.getCell(`B${r}`); hc.value = h; hc.font = font({ bold: true, color: { argb: i < 6 ? C.orange : C.ink3 } }); hc.alignment = { vertical: "top", indent: 1 };
    start.mergeCells(`C${r}:G${r}`); const tc = start.getCell(`C${r}`); tc.value = txt; tc.font = font({ color: { argb: C.ink } }); tc.alignment = { wrapText: true, vertical: "top" };
    start.getRow(r).height = 28;
    for (let cI = 2; cI <= 7; cI++) start.getCell(r, cI).border = { bottom: thin };
  });
  if (opts.dashboardUrl) { start.getCell("B13").value = { text: "Open the dashboard →", hyperlink: opts.dashboardUrl }; start.getCell("B13").font = font({ bold: true, color: { argb: C.indigo }, underline: true }); start.getCell("B13").alignment = { indent: 1 }; }

  // Example rows (on this page only, so nothing here is uploaded as data).
  const exR = 22 + months.length + 2;
  start.getCell(`B${exR}`).value = "Example: how one BL is typed on the Export tab"; start.getCell(`B${exR}`).font = font({ size: 12, bold: true });
  const exHead = ["BL number", "Containers", "Container numbers", "Budget / container", "Carrier invoices (AED)", "Forwarder (USD)"];
  const exVal: (string | number)[] = ["CHP0193468", 3, "CAIU5660159, AMCU9387280, CGMU5689430", 13967.6, 128941.89, "None"];
  exHead.forEach((h, i) => { const c = start.getCell(exR + 1, 2 + i); c.value = h; c.font = font({ bold: true, size: 9, color: { argb: C.headInk } }); c.fill = fill(C.head); c.alignment = { wrapText: true, vertical: "middle" }; });
  exVal.forEach((v, i) => { const c = start.getCell(exR + 2, 2 + i); c.value = v; c.font = font({ color: { argb: C.input } }); c.border = box; c.alignment = { wrapText: true, vertical: "top" }; if (typeof v === "number" && i >= 3) c.numFmt = "#,##0.00"; });
  start.getRow(exR + 1).height = 28; start.getRow(exR + 2).height = 40;
  start.getCell(`B${exR + 3}`).value = "Everything grey on the row (insurance, budget, spent, saving, status) then fills itself in."; start.getCell(`B${exR + 3}`).font = font({ italic: true, color: { argb: C.ink3 } });

  // Print one page wide, landscape, headers repeated.
  for (const ws of [start, exp, imp, lists]) ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };
  exp.pageSetup.printTitlesRow = `${HEAD}:${HEAD}`; imp.pageSetup.printTitlesRow = `${HEAD}:${HEAD}`;

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}
