import type { ColumnValue, ParsedSheet, ParsedWorkbook, RawCell } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";
import { COUNTRIES } from "./freight";

/**
 * Al Foah export freight in the savings report. The Al Foah "Import-Export 2026" workbook keeps one row per container on
 * its Export sheet with the freight actually paid ("Shipment Cost"), the freight price given to the sales team
 * ("Cost Given to Sales Team") and the difference ("Margin"). Al Foah's saving is that margin, taken exactly as the sheet
 * has it (user decision 2026-12-17: "honest as the excel"): every row counts, the loss-making containers included,
 * rows still waiting for a container number included, dated by the loading date as the owner's own pivot (Sheet1) is.
 * Where the typed margin is not cost given minus cost, the typed margin is kept and the row carries a note.
 */

export const ALFOAH_UNIT = "Al Foah";
export const ALFOAH_STREAM = "Al Foah export freight";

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
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

/** The Export sheet: container rows with the freight cost, the price given to sales and the margin. */
export function isAlFoahFreightSheet(sheet: ParsedSheet): boolean {
  const k = new Set(sheet.headers.map(hk));
  return k.has("container number") && k.has("shipment cost") && k.has("cost given to sales team") && k.has("margin");
}

export interface AlFoahRow {
  sheetRow: number; line: string; container: string | null; bl: string | null; booking: string | null; customer: string | null; incoterms: string | null;
  carrier: string | null; product: string | null; pol: string | null; country: string | null; pod: string | null; date: number | null; dateSource: string;
  status: string | null; given: number | null; cost: number | null; margin: number | null; note: string | null;
  vessel: string | null; containerType: string | null; loading: number | null; ets: number | null; eta: number | null; etaRevised: number | null; delay: number | null;
  costs: { carrier: number | null; transport: number | null; clearance: number | null; docs: number | null; extra: number | null };
  sales: string | null; fpol: string | null; weightT: number | null; transit: number | null; planned: number | null; late: number | null; fixes: { field: string; from: string; to: string; reason: string }[];
}
export interface AlFoahResult { rows: AlFoahRow[]; sheetName: string; margin: number; losses: { rows: number; margin: number }; noContainer: number; mismatches: number; mismatchSum: number; mismatchBait: number; pivot: number | null; pivotVolume: { containers: number; tonnes: number } | null; tonnes: number }

const titled = (v: string) => v.replace(/\s+/g, " ").trim().replace(/(^|[\s(/-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
const pickCountry = (v: string | null) => (v ? (v.trim().toLowerCase() === "netherland" ? "Netherlands" : COUNTRIES[v.trim().toLowerCase()] ?? titled(v)) : null);
/** Port spellings as typed in the sheet, folded to one name each (display only). */
const PORTS: Record<string, string> = {
  "khor al fakkan": "Khor Fakkan", "khorfakkan": "Khor Fakkan", "khor fakkan": "Khor Fakkan", sohar: "Sohar", "al saad": "Al Saad", fujairah: "Fujairah", mersin: "Mersin",
  "khalifa port": "Khalifa Port", "jebel ali": "Jebel Ali", "iskenderun": "Iskenderun", "i̇skenderun": "Iskenderun", iskenderum: "Iskenderun", jeddah: "Jeddah", rijeka: "Rijeka",
  "nhava sheva": "Nhava Sheva", jakarta: "Jakarta", "jakarta port": "Jakarta", chittagong: "Chittagong", mombasa: "Mombasa", mogadishu: "Mogadishu", pranagua: "Paranagua", paranagua: "Paranagua",
  "dar es salaam": "Dar es Salaam", "progreso, mexico": "Progreso", "puerto progreso": "Progreso", klang: "Port Klang", "götheborg": "Gothenburg", gotheborg: "Gothenburg", bureimi: "Buraimi",
};
const pickPort = (v: string | null) => { if (!v) return null; const t = v.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim(); return PORTS[t.toLowerCase()] ?? titled(t); };
/** Carriers typed in different cases (display only); GCS/MSC is a separate booking route and stays apart. */
const CARRIERS: Record<string, string> = { msc: "MSC", ganges: "Ganges", "bait alez": "Bait Alez", "gt line": "GT Line", "cma cgm": "CMA CGM", kmtc: "KMTC", ascl: "ASCL" };
const pickCarrier = (v: string | null) => (v ? CARRIERS[v.trim().toLowerCase()] ?? v.trim() : null);
const pickCustomer = (v: string | null) => { if (!v) return null; const t = v.replace(/\s+/g, " ").trim(); return /^bait al tamou?r$/i.test(t) ? "Bait Al Tamour" : t; };
const DAY = 86400000;
const dstr = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const status = (v: string | null) => {
  if (!v) return null;
  const s = v.toLowerCase();
  if (/deliver/.test(s)) return "Delivered";
  if (/transit/.test(s)) return "In transit"; // "In-Transit" and "In Transit"
  if (/cheas|chas/.test(s)) return "Chased";
  if (/origin|port/.test(s)) return "At origin port";
  if (/plan/.test(s)) return "Planned";
  if (/return/.test(s)) return "Returned";
  return v;
};

export function readAlFoah(sheet: ParsedSheet, wb?: ParsedWorkbook): AlFoahResult {
  const keys = new Map<string, string>();
  for (const h of sheet.headers) { const k = hk(h); if (!keys.has(k)) keys.set(k, h); }
  const g = (r: { cells: Record<string, RawCell> }, k: string) => { const h = keys.get(k); return h ? r.cells[h] ?? null : null; };
  const out: AlFoahRow[] = [];
  let margin = 0, lossRows = 0, lossSum = 0, noContainer = 0, mismatches = 0, mismatchSum = 0, mismatchBait = 0;
  for (const r of sheet.rows) {
    const customer = text(g(r, "customer name")), container = text(g(r, "container number"));
    const m = num(g(r, "margin")), cost = num(g(r, "shipment cost")), given = num(g(r, "cost given to sales team"));
    // A container row names a customer, or carries a container, a BL or a margin. The totals line under a table has none of these.
    if (!customer && !container && !text(g(r, "bl number")) && m === null) continue;
    const loading = toMs(g(r, "loading date")), ets = toMs(g(r, "ets"));
    let eta = toMs(g(r, "eta")), etaRevised = toMs(g(r, "revised eta"));
    const fixes: AlFoahRow["fixes"] = [];
    // A planned sailing in late December with an arrival typed in January or February of the same year: the arrival is next year.
    const nextYear = (ms: number | null, field: string) => {
      if (ms === null || ets === null || ets - ms < 180 * DAY) return ms;
      const d = new Date(ms); const fixed = Date.UTC(d.getUTCFullYear() + 1, d.getUTCMonth(), d.getUTCDate());
      fixes.push({ field, from: dstr(ms), to: dstr(fixed), reason: `Sails ${dstr(ets)} but the ${field} was typed in the year before; read as the next year.` });
      return fixed;
    };
    eta = nextYear(eta, "ETA"); etaRevised = nextYear(etaRevised, "Revised ETA");
    if (loading !== null && ets !== null && ets < loading) fixes.push({ field: "ETS", from: dstr(ets), to: "kept as typed", reason: `Sailing date ${dstr(ets)} is before the loading date ${dstr(loading)}; worth checking in the sheet.` });
    // Transit = latest arrival date − sailing date (the sheet's "Revised TT"), planned = ETA − sailing date; worked out from the dates.
    const arrive = etaRevised ?? eta;
    const transit = arrive !== null && ets !== null ? Math.round((arrive - ets) / DAY) : null;
    const planned = eta !== null && ets !== null ? Math.round((eta - ets) / DAY) : null;
    const delayDays = etaRevised !== null && eta !== null ? Math.round((etaRevised - eta) / DAY) : num(g(r, "delay days"));
    const unitTxt = (text(g(r, "ton kg")) ?? "ton").toLowerCase();
    const w = num(g(r, "total weight"));
    const weightT = w === null || w === 0 ? null : /kg/.test(unitTxt) ? w / 1000 : w;
    const salesRaw = text(g(r, "sales person"));
    let note: string | null = null;
    // The margin is normally the formula "price given − cost"; here it was typed as a number and the cost changed after.
    if (m !== null && given !== null && cost !== null && Math.abs(given - cost - m) > 1) {
      mismatches++; mismatchSum += m - (given - cost); if (customer && /bait/i.test(customer)) mismatchBait++;
      note = `Margin typed as ${fmt(m)}; price given to sales minus the cost now on the row is ${fmt(given - cost)}. The sheet's figure is used.`;
    }
    if (!container) noContainer++;
    if (m !== null) { margin += m; if (m < 0) { lossRows++; lossSum += m; } }
    const bl = text(g(r, "bl number")), booking = text(g(r, "booking number"));
    out.push({
      sheetRow: r.row, line: `ALF-${r.row}`, container, bl, booking, customer: pickCustomer(customer), incoterms: text(g(r, "incoterms")),
      carrier: pickCarrier(text(g(r, "carrier"))), product: text(g(r, "product name")), pol: pickPort(text(g(r, "pol"))), country: pickCountry(text(g(r, "pod country"))), pod: pickPort(text(g(r, "pod"))),
      date: loading ?? ets, dateSource: loading ? "Loading date" : ets ? "Sailing date" : "No date", status: status(text(g(r, "shipment status"))), given, cost, margin: m, note,
      vessel: text(g(r, "vessel name")), containerType: (() => { const c = text(g(r, "container type")); return c ? c.replace(/\s+/g, "").toUpperCase() : null; })(),
      loading, ets, eta, etaRevised, delay: delayDays,
      sales: salesRaw ? titled(salesRaw) : null, fpol: pickPort(text(g(r, "fpol"))) ?? pickPort(text(g(r, "pol"))), weightT, transit: transit !== null && transit >= 0 ? transit : null, planned: planned !== null && planned >= 0 ? planned : null,
      late: delayDays === null ? null : delayDays > 0 ? 1 : 0, fixes,
      // The sheet repeats Carrier / Transport / Clearance under Invoice Number, PO Number, Invoice Amount and Payment Status; the amounts are the 4th (Additional Charge: 3rd).
      costs: { carrier: num(g(r, "carrier 4")), transport: num(g(r, "transport 4")), clearance: num(g(r, "clearance 4")), docs: num(g(r, "documentation charge")), extra: num(g(r, "additional charge 3")) },
    });
  }
  // The owner's pivots (Sheet1): the Grand Total of "Sum of Margin" and, in the newer file, of containers and tonnage by month.
  let pivot: number | null = null, pivotVolume: { containers: number; tonnes: number } | null = null;
  for (const grid of Object.values(wb?.grids ?? {})) {
    let section: "margin" | "volume" | null = null;
    for (const row of grid) {
      const cells = row.filter((c): c is string => typeof c === "string").map((c) => c.trim().toLowerCase());
      if (cells.some((c) => /sum of margin/.test(c))) { section = "margin"; continue; }
      if (cells.some((c) => /container/.test(c)) && cells.some((c) => /^ton/.test(c))) { section = "volume"; continue; }
      const i = row.findIndex((c) => typeof c === "string" && /^grand total$/i.test(c.trim()));
      if (i < 0 || !section) continue;
      const nums = row.slice(i + 1).filter((c): c is number => typeof c === "number");
      if (!nums.length) continue; // "Grand Total" as a column heading
      if (section === "margin" && nums.length && pivot === null) pivot = nums[nums.length - 1];
      if (section === "volume" && nums.length >= 2 && pivotVolume === null) pivotVolume = { containers: nums[0], tonnes: nums[1] };
      section = null;
    }
  }
  return { rows: out, sheetName: cleanText(sheet.name), margin, losses: { rows: lossRows, margin: lossSum }, noContainer, mismatches, mismatchSum, mismatchBait, pivot, pivotVolume, tonnes: out.reduce((t, r) => t + (r.weightT ?? 0), 0) };
}

/** The reconciliation line for Al Foah. */
export function alFoahRecon(a: AlFoahResult): Record<string, ColumnValue> {
  const notes = [
    `Al Foah's saving is the margin between the freight price given to sales and the freight actually paid, taken exactly as the sheet has it, dated by the loading date as the owner's pivot is.`,
    a.pivot !== null ? (Math.abs(a.pivot - a.margin) < 1 ? `The owner's pivot (Sheet1) shows ${fmt(a.pivot)}: it matches.` : `The owner's pivot (Sheet1) shows ${fmt(a.pivot)}, ${fmt(Math.abs(a.pivot - a.margin))} AED ${a.pivot > a.margin ? "more" : "less"} than the rows add up to.`) : "",
    a.pivotVolume ? (Math.abs(a.pivotVolume.containers - a.rows.length) < 1 && Math.abs(a.pivotVolume.tonnes - a.tonnes) < 1 ? `His containers and tonnage pivot (${fmt(a.pivotVolume.containers)} containers, ${fmt(a.pivotVolume.tonnes)} t) matches the rows.` : `His containers and tonnage pivot shows ${fmt(a.pivotVolume.containers)} containers and ${fmt(a.pivotVolume.tonnes)} t; the rows give ${fmt(a.rows.length)} and ${fmt(a.tonnes)} t.`) : "",
    a.losses.rows ? `${a.losses.rows} containers cost more than the price given to sales (${fmt(a.losses.margin)} AED); they are counted, as in the sheet.` : "",
    a.noContainer ? `${a.noContainer} rows have no container number yet; they are counted, as in the sheet.` : "",
    a.mismatches ? `On ${a.mismatches} rows (${a.mismatchBait} of them Bait Al Tamour) the margin is a typed number instead of the formula price given minus cost, and costs were added to those rows afterwards (an additional charge, clearance), so their margin is ${fmt(Math.abs(a.mismatchSum))} AED ${a.mismatchSum > 0 ? "higher" : "lower"} than the costs now on the rows give. The sheet's figure is used, as agreed; on the latest costs the Al Foah margin would be ${fmt(a.margin - a.mismatchSum)} AED. Each row is listed on the Data quality page.` : "",
  ].filter(Boolean);
  return { unit: ALFOAH_UNIT, sheet: a.sheetName, rows: a.rows.length, sheet_savings: Math.round(a.margin), summary: a.pivot === null ? null : Math.round(a.pivot), duplicates: null, duplicate_savings: null, counted: a.rows.length, counted_savings: Math.round(a.margin), note: notes.join(" ") };
}
