import type { AuxSheet, ColumnValue, ParsedWorkbook, RawCell } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";

/**
 * Clearance savings worked out from a standard rate: the cost of one shipment through the old port and through the new
 * one, times the number of shipments. A two-tab sheet with no shipment list, so it gives one line per cost item and no
 * month, supplier or transit. The sheet does not name its business unit: its goods (raw material, paper bags, sewing
 * thread, bulk vessels) are Grand Mills'. A proper shipment list for the unit replaces these lines when it is uploaded.
 */
export const GRAND_MILLS_UNIT = "Grand Mills";
export const PORT_STREAM = "Khalifa Port self clearance";
export const RATE_STATUS = "Standard rate × shipments";
export interface RateItem { row: number; title: string; before: number; after: number }
export interface RateSavings { sheet: string; items: RateItem[]; before: string; after: string; shipments: number; containers: number; statedTotal: number | null; types: { type: string; shipments: number; counted: boolean }[] }

const hk = (v: RawCell | undefined) => (typeof v === "string" ? cleanText(v).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() : "");
const r2 = (x: number) => Math.round(x * 100) / 100;
const ITEMS: [RegExp, string][] = [[/^port charges/, "Port charges"], [/^customs clearance/, "Customs clearance"], [/^delivery order/, "Delivery order"], [/^transport/, "Transport"], [/^additional transport/, "Additional transport"]];
/** A cost line: a known name, else the sheet's own words without the "/ CONT" unit. */
const itemName = (v: RawCell | undefined): string | null => { const k = hk(v); if (!k) return null; const hit = ITEMS.find(([re]) => re.test(k)); if (hit) return hit[1]; const t = cleanText(String(v)).replace(/\s*\/.*$/, "").toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
const PER: Record<string, string> = { "Additional transport": "per shipment", "Port charges": "per container", "Customs clearance": "per declaration (BOE)", "Delivery order": "per BL", Transport: "per container" };
const TYPES: [RegExp, string, boolean][] = [[/^number of raw material/, "Raw material and additives (FCL)", true], [/^number of spare parts/, "Spare parts, paper bags and sewing thread (FCL)", true], [/^number of lcl/, "LCL", false], [/^number of bulk/, "Bulk vessel", false], [/^number of air/, "Air freight", false]];

export function readRateSavings(wb: ParsedWorkbook): RateSavings | null {
  const grids = Object.entries(wb.grids ?? {});
  const hit = grids.find(([, g]) => g.some((r) => /^saving shipment/.test(hk(r[0]))) && g.some((r) => /^number of shipments$/.test(hk(r[0]))));
  if (!hit) return null;
  const [sheet, g] = hit;
  const val = (rows: RawCell[][], re: RegExp) => { const v = rows.find((r) => re.test(hk(r[0])))?.[1]; return typeof v === "number" ? v : null; };
  // Two blocks of the same cost items, each under the name of its port.
  const blocks: { name: string; costs: Map<string, { v: number; row: number }> }[] = [];
  // A block is a port name, then its cost lines (known or new ones), then a total without a label.
  let open = false;
  g.forEach((r, i) => {
    const k = hk(r[0]);
    if (open && k && typeof r[1] === "number") blocks[blocks.length - 1].costs.set(itemName(r[0])!, { v: r[1], row: i + 1 });
    else if (k && (r[1] === null || r[1] === undefined) && ITEMS.some(([re]) => re.test(hk(g[i + 1]?.[0])))) { blocks.push({ name: cleanText(String(r[0])), costs: new Map() }); open = true; }
    else open = false;
  });
  const shipments = val(g, /^number of shipments$/);
  if (blocks.length !== 2 || !shipments) return null;
  const counts = grids.find(([, x]) => x.some((r) => /^total number of container/.test(hk(r[0]))))?.[1] ?? [];
  const name = (s: string) => (/fakkan/i.test(s) ? "Khor Fakkan" : /abu dhabi|khalifa/i.test(s) ? "Khalifa Port" : s);
  return {
    sheet: "Clearance savings", before: name(blocks[0].name), after: name(blocks[1].name), shipments, containers: val(counts, /^total number of container/) ?? shipments, statedTotal: val(g, /^total savings/),
    items: [...new Set([...blocks[0].costs.keys(), ...blocks[1].costs.keys()])].map((t) => ({ title: t, b: blocks[0].costs.get(t), a: blocks[1].costs.get(t) })).map((x) => ({ title: x.title, row: x.a?.row ?? x.b!.row, before: x.b?.v ?? 0, after: x.a?.v ?? 0 })),
    types: TYPES.map(([re, type, counted]) => ({ type, shipments: val(counts, re) ?? 0, counted })).filter((t) => t.shipments > 0),
  };
}
export const rateLine = (r: RateSavings, i: RateItem) => ({ before: r2(i.before * r.shipments), after: r2(i.after * r.shipments), saving: r2((i.before - i.after) * r.shipments), per: r2(i.before - i.after), detail: !i.before ? `A new cost at ${r.after}: ${i.after.toLocaleString("en-US")} per shipment` : `${PER[i.title] ?? "per shipment"}: ${i.before.toLocaleString("en-US")} → ${i.after.toLocaleString("en-US")}` });

export function rateAux(r: RateSavings): Record<string, AuxSheet> {
  const n = (id: string, label: string, format: "decimal" | "integer" = "integer") => ({ id, label, type: "number" as const, format });
  const rows: Record<string, ColumnValue>[] = r.items.map((i) => { const l = rateLine(r, i); return { unit: GRAND_MILLS_UNIT, item: i.title, basis: PER[i.title] ?? "", before: i.before, after: i.after, saved: l.per, total: l.saving }; });
  const sum = (k: string) => r2(rows.reduce((a, x) => a + (x[k] as number), 0));
  rows.push({ unit: GRAND_MILLS_UNIT, item: "One shipment", basis: "", before: sum("before"), after: sum("after"), saved: sum("saved"), total: sum("total") });
  return {
    port_rates: { id: "port_rates", label: "Cost of one shipment", columns: [{ id: "item", label: "Cost", type: "string" }, { id: "basis", label: "Charged", type: "string" }, n("before", r.before, "decimal"), n("after", r.after, "decimal"), n("saved", "Saved", "decimal"), n("total", `× ${r.shipments} shipments`)], rows },
    port_shipments: { id: "port_shipments", label: "Shipments", columns: [{ id: "type", label: "Shipments", type: "string" }, n("shipments", "Number"), { id: "counted", label: "In the saving", type: "string" }], rows: r.types.map((t) => ({ unit: GRAND_MILLS_UNIT, type: t.type, shipments: t.shipments, counted: t.counted ? "Counted" : "No saving on the sheet" })) },
  };
}
export function rateRecon(r: RateSavings): Record<string, ColumnValue> {
  const total = r2(r.items.reduce((a, i) => a + rateLine(r, i).saving, 0)), left = r.types.filter((t) => !t.counted);
  return { unit: GRAND_MILLS_UNIT, sheet: r.sheet, rows: r.shipments, sheet_savings: r.statedTotal, summary: null, duplicates: null, duplicate_savings: null, counted: r.shipments, counted_savings: total,
    note: `A standard rate for one shipment (${r.before} against ${r.after}) times ${r.shipments} shipments, with no shipment list behind it yet.${left.length ? ` ${left.reduce((a, t) => a + t.shipments, 0)} other shipments (${left.map((t) => `${t.shipments} ${t.type}`).join(", ")}) carry no saving on the sheet.` : ""} The cost of clearing in-house is not deducted.` };
}
