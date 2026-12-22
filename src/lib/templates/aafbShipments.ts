import type { ParsedWorkbook, RawCell } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";
import { parseLooseDate } from "@/lib/excel/parse";
import { isShipmentDump } from "./aafbFreight";

/**
 * Al Ain Food's list of import shipments (one row per BL or truck, with departure, ETA, containers and port charges), for
 * the Shipments & transit page. These rows carry no savings: the money side of the same shipments is counted from the
 * savings sheets. Transit is worked out from the dates; two kinds of slips are handled and noted on the row:
 * - departure and arrival typed in each other's column (an arrival three weeks or more before the departure) are swapped;
 * - an arrival a few days before the departure, or a transit more than three times the usual for that loading port, is
 *   shown but left out of the transit averages.
 */
export const TRACK_STREAM = "Shipment tracking";

export interface ShipmentRow {
  line: string; sheet: string; sheetRow: number; mode: "Sea" | "Road"; supplier: string | null; country: string | null; goods: string | null; bl: string;
  carrier: string | null; vessel: string | null; incoterm: string | null; fpol: string | null; pod: string | null; route: string | null;
  departure: number | null; arrival: number | null; transit: number | null; status: string | null; units: number | null; charges: number | null;
  notes: { field: string; from: string; to: string; reason: string }[];
}

const DAY = 86400000;
const hk = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const text = (v: RawCell | undefined): string | null => (v === null || v === undefined || typeof v === "boolean" ? null : cleanText(String(v)) || null);
const num = (v: RawCell | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?[\d,]+(\.\d+)?$/.test(v.trim()) ? Number(v.replace(/,/g, "")) : null);
const ms = (v: RawCell | undefined): number | null => { if (typeof v !== "string") return null; const t = /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : parseLooseDate(v); return t === null || Number.isNaN(t) ? null : t; };
const dmy = (t: number) => new Date(t).toISOString().slice(0, 10).split("-").reverse().join("/");
const title = (s: string) => s.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (_, p, c) => p + c.toUpperCase());
/** Shouted names in title case; names typed normally stay as they are. */
const calm = (s: string) => (s.length > 5 && s === s.toUpperCase() ? title(s) : s);

const fold = (rules: [RegExp, string][]) => (v: string | null) => { if (!v) return null; const k = hk(v); return rules.find(([re]) => re.test(k))?.[1] ?? calm(v); };
const place = fold([[/ghuwaifat/, "Ghuwaifat border"], [/khalifa/, "Khalifa Port"], [/khor ?fakkan/, "Khor Fakkan"], [/^fuj/, "Fujairah"], [/jebel ali/, "Jebel Ali"], [/ajman/, "Ajman"], [/wathba/, "Al Wathba"], [/sok+[hk]na/, "Ain Sokhna"], [/algeciras/, "Algeciras"], [/barcelona/, "Barcelona"], [/^bar\b/, "Bar"]]);
const line = fold([[/^msc\b/, "MSC"], [/hapag/, "Hapag-Lloyd"], [/^kmtc/, "KMTC"], [/^cma/, "CMA CGM"], [/^agthia egypt/, "Agthia Egypt trucks"], [/emirates shipping/, "Emirates Shipping Line"]]);
const goods = fold([[/^(fv|frozen vegetables?)$/, "Frozen vegetables"], [/^(tp|tomato paste)$/, "Tomato paste"], [/^rice$/, "Rice"], [/^voss( water)?$/, "VOSS water"], [/^water fg$/, "Water"], [/^packaging/, "Packaging material"], [/^olive oil/, "Olive oil"], [/^raw material/, "Raw materials"], [/^vegetable oil/, "Vegetable oil"]]);
const supplier = fold([[/^voss/, "VOSS"], [/^agristo/, "Agristo"], [/^ardo/, "Ardo"], [/^dawn frozen/, "Dawn Frozen Foods"], [/^ricegrowers/, "Ricegrowers Middle East"], [/^tex year/, "Tex Year"], [/^ganesha/, "Ganesha Ecopet"], [/^pellicone/, "Pellicone Italia"], [/^comex/, "Comex"], [/^reliance/, "Reliance Industries"]]);
const incoterm = fold([[/^ex work/, "Ex-works (we arrange)"], [/^cost freight|^cost and freight|^cfr/, "Cost & freight (supplier)"], [/^delivery at place|^dap/, "Delivered at place"]]);
const status = fold([[/^deliver/, "Delivered"], [/customs/, "In customs"], [/transit/, "In transit"], [/^pending/, "Pending"]]);

export function readAafbShipments(wb: ParsedWorkbook): ShipmentRow[] {
  const sheet = wb.sheets.find(isShipmentDump);
  if (!sheet) return [];
  const col = (re: RegExp) => sheet.headers.find((h) => re.test(hk(h)));
  const c = { supplier: col(/^supplier/), country: col(/^country of origin/), pol: col(/^port of loading/), pod1: col(/^initial port/), pod2: col(/^final port/), bl: col(/^bill of lading/), line: col(/^shipping line/), vessel: col(/^vessel/), mode: col(/^shipment mode/), goods: col(/^commodity/), inco: col(/^incoterm/), status: col(/^status/), eta: col(/^current eta/), dep: col(/^departure date/), units: col(/^container number/), charges: col(/^destination charges/) };
  const name = cleanText(sheet.name);
  const out: ShipmentRow[] = [];
  for (const r of sheet.rows) {
    const v = (h?: string) => (h ? r.cells[h] : null);
    const bl = text(v(c.bl));
    if (!bl) continue;
    const notes: ShipmentRow["notes"] = [];
    let departure = ms(v(c.dep)), arrival = ms(v(c.eta)), transit: number | null = null;
    if (departure !== null && arrival !== null) {
      const days = Math.round((arrival - departure) / DAY);
      if (days <= -21) {
        notes.push({ field: "Departure and ETA", from: `${dmy(departure)} and ${dmy(arrival)}`, to: `${dmy(arrival)} and ${dmy(departure)}`, reason: "The two dates were typed in each other's column (the arrival was before the departure)" });
        [departure, arrival] = [arrival, departure];
        transit = -days;
      } else if (days < 0) notes.push({ field: "Transit", from: `${days} days`, to: "not counted", reason: "The ETA is before the departure date; left out of the transit averages" });
      else transit = days;
    }
    const typedMode = text(v(c.mode)), country = text(v(c.country)), pol = place(text(v(c.pol)));
    const mode = typedMode && /road|truck/i.test(typedMode) ? "Road" : "Sea";
    if (!typedMode) notes.push({ field: "Shipment mode", from: "empty", to: "Sea", reason: "No mode typed; it has a vessel and a shipping line" });
    const pod = place(text(v(c.pod2)) ?? text(v(c.pod1)));
    out.push({ line: `SHIP-${r.row}`, sheet: name, sheetRow: r.row, mode, supplier: supplier(text(v(c.supplier))), country, goods: goods(text(v(c.goods))), bl, carrier: line(text(v(c.line))),
      vessel: mode === "Sea" ? text(v(c.vessel))?.replace(/^accessible text /i, "") ?? null : null, incoterm: incoterm(text(v(c.inco))), fpol: pol, pod, route: [pol ?? country, pod].filter(Boolean).join(" → ") || null,
      departure, arrival, transit, status: status(text(v(c.status))), units: num(v(c.units)), charges: num(v(c.charges)), notes });
  }
  // A transit far beyond the usual for its loading port is a date slip more often than a slow ship.
  const by = new Map<string, number[]>();
  for (const s of out) if (s.transit !== null && s.fpol) { const k = `${s.mode}|${s.fpol}`; by.set(k, [...(by.get(k) ?? []), s.transit]); }
  for (const s of out) {
    const all = s.fpol ? by.get(`${s.mode}|${s.fpol}`) ?? [] : [];
    if (s.transit === null || all.length < 5) continue;
    const usual = [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)];
    if (s.transit > 3 * usual && s.transit - usual > 30) {
      s.notes.push({ field: "Transit", from: `${s.transit} days`, to: "not counted", reason: `The usual transit from ${s.fpol} is about ${usual} days; check the departure date. Left out of the transit averages` });
      s.transit = null;
    }
  }
  return out;
}
