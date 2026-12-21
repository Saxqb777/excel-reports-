import type { ColumnValue, Fix, ParsedSheet, ParsedWorkbook, RawCell } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";

/**
 * BMB export freight savings. The BMB shipments tracker keeps one row per container on its export sheet; the freight
 * for a BL is booked on the BL's first container row and the containers under it are left blank. On that first row
 * the sheet adds up what was spent (carrier invoices, the forwarder's invoice, documents charges and cargo insurance),
 * sets it against the freight budget the customer approved ("USA Approved", USD per container × containers) and calls
 * the difference the saving. This module reads that sheet the same way, with the arithmetic redone from the parts so
 * a slip in one row's formula does not carry into the totals:
 * - each BL is a run of rows with the same BL number; a row without one is a container on its own;
 * - the BL's budget, cost and saving are spread evenly over its containers (the sheet's own "per container" figure);
 * - costs in AED (carrier, Noatum, documents, insurance) are turned into USD at 3.675, the sheet's own rate, and the
 *   forwarder's invoice (Barsan) is already in USD;
 * - a BL with invoice numbers is "Invoiced"; one with an agreed amount but no invoice number yet is "Agreed rate, not
 *   invoiced yet"; one with neither a cost nor a budget is "No cost recorded yet" and carries no saving.
 * Every place where the sheet's figure differs from the recomputed one is noted on the row (Data quality page) and in
 * the reconciliation.
 */

export const BMB_UNIT = "BMB";
export const BMB_STREAM = "Export freight";
export const SHEET_RATE = 3.675;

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
const usd = (n: number) => Math.round(n).toLocaleString("en-US");

/** The export sheet: it has the budget ("… Approved"), the spend in AED and the saving. */
export function isBmbExportSheet(sheet: ParsedSheet): boolean {
  const k = sheet.headers.map(hk);
  return k.some((h) => /approved$/.test(h)) && k.includes("total spent in aed") && k.some((h) => /^savings$/.test(h)) && k.includes("bl number");
}

export interface BmbCols { [k: string]: string | undefined }
function colsOf(sheet: ParsedSheet): BmbCols {
  const hs = sheet.headers, keys = hs.map(hk);
  const pick = (t: (k: string) => boolean) => { const i = keys.findIndex(t); return i >= 0 ? hs[i] : undefined; };
  const all = (t: (k: string) => boolean) => hs.filter((_, i) => t(keys[i]));
  const c: BmbCols = {
    customer: pick((k) => k === "customer"), invoice: pick((k) => k === "bmb invoice no"), invAmount: pick((k) => k === "invoice amount"),
    goods: pick((k) => k === "des"), pol: pick((k) => k === "pol"), pod: pick((k) => k === "pod"), line: pick((k) => k === "shipping line"),
    bl: pick((k) => k === "bl number"), booking: pick((k) => k === "shipping line booking number"), container: pick((k) => k === "containers number"),
    eta: pick((k) => k === "current eta"), eta0: pick((k) => k === "initial eta"), ets: pick((k) => k === "final ets"), ets0: pick((k) => k === "initial ets"), invDate: pick((k) => k === "invoice date"),
    noatum: pick((k) => /^notaum invoice amount|^noatum invoice amount/.test(k)), noatumNo: pick((k) => /^notum invoice no|^noatum invoice no/.test(k)),
    barsan: pick((k) => k === "invoice amount 2"), barsanNo: pick((k) => k === "barsan invoice number"),
    docs: pick((k) => k === "documents charges"), insurance: pick((k) => k === "insurance"),
    spentAed: pick((k) => k === "total spent in aed"), spentUsd: pick((k) => k === "total spent in usd"),
    budget: pick((k) => /approved$/.test(k)), saving: pick((k) => k === "savings"), terms: pick((k) => k === "shipping terms"),
  };
  c.__cma = all((k) => /^cma invoice amount \d/.test(k)).join("\u0001");
  c.__cmaNo = all((k) => /^cma invoice \d/.test(k)).join("\u0001");
  return c;
}

const COUNTRY: [RegExp, string][] = [[/new york|usa|united states|america/i, "United States"], [/montreal|toronto|vancouver|canada/i, "Canada"]];
const PORT: [RegExp, string][] = [[/fujairah/i, "Fujairah"], [/mersin/i, "Mersin"], [/jebel ali/i, "Jebel Ali"], [/khalifa/i, "Khalifa Port"]];
const CARRIER: [RegExp, string][] = [[/^cma/i, "CMA CGM"], [/hapag/i, "Hapag-Lloyd"], [/turkan|turkon/i, "Turkon"], [/msc/i, "MSC"], [/maersk/i, "Maersk"]];
const pickName = (rules: [RegExp, string][], v: string | null) => (v ? rules.find(([re]) => re.test(v))?.[1] ?? v : null);
const titleWords = (s: string) => s.trim().toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase());
const customerName = (v: string | null) => (!v ? null : /america/i.test(v) ? "BMB America" : /canada/i.test(v) ? "BMB Canada" : v.replace(/\s*-\s*/g, " "));

export type CostStatus = "Invoiced" | "Agreed rate, not invoiced yet" | "No cost recorded yet";
export interface BmbRow {
  sheetRow: number; line: string; bl: string | null; containers: number; container: string | null; customer: string | null; goods: string | null;
  invoice: string | null; pol: string | null; pod: string | null; country: string | null; carrier: string | null; forwarder: string | null;
  date: number | null; dateSource: string; eta?: number | null; etaRevised?: number | null; arrival?: number | null; budgetUsd: number | null; spentUsd: number | null; savingUsd: number | null; status: CostStatus;
  notes: Omit<Fix, "row">[];
}
export interface BmbResult { /** The BLs as typed (for the upload template). */ blList?: import("./bmbTemplate").BmbBl[]; rows: BmbRow[]; sheetName: string; sheetSaving: number; counted: number; bls: number; containers: number; notes: string[]; byStatus: Record<CostStatus, { containers: number; saving: number }> }

/** Reads the export sheet into one row per container (see the module note). */
export function readBmb(sheet: ParsedSheet): BmbResult {
  const c = colsOf(sheet);
  const cma = (c.__cma ?? "").split("\u0001").filter(Boolean), cmaNo = (c.__cmaNo ?? "").split("\u0001").filter(Boolean);
  const v = (r: { cells: Record<string, RawCell> }, h?: string) => (h ? r.cells[h] ?? null : null);
  // A row is a container if it names a customer and carries a container number, a BL or an invoice.
  const rows = sheet.rows.filter((r) => text(v(r, c.customer)) && (text(v(r, c.container)) || text(v(r, c.bl)) || text(v(r, c.invoice)) || num(v(r, c.budget))));
  // Runs of consecutive rows with the same BL number make one BL.
  const groups: (typeof rows)[] = [];
  for (const r of rows) {
    const bl = text(v(r, c.bl));
    const last = groups[groups.length - 1];
    const lastBl = last ? text(v(last[0], c.bl)) : null;
    if (last && bl && lastBl && bl.toUpperCase().replace(/\s/g, "") === lastBl.toUpperCase().replace(/\s/g, "")) last.push(r); else groups.push([r]);
  }
  const out: BmbRow[] = [];
  const blList: NonNullable<BmbResult["blList"]> = [];
  const sheetNotes: string[] = [];
  let sheetSaving = 0, counted = 0;
  const byStatus: BmbResult["byStatus"] = { "Invoiced": { containers: 0, saving: 0 }, "Agreed rate, not invoiced yet": { containers: 0, saving: 0 }, "No cost recorded yet": { containers: 0, saving: 0 } };
  let docsAsUsd = 0, docsAsUsdSum = 0;
  // The budget per container most used for each destination.
  const usualBudget = new Map<string, number>();
  {
    const counts = new Map<string, Map<number, number>>();
    for (const g of groups) {
      const lead = g.find((r) => (num(v(r, c.budget)) ?? 0) > 0);
      const b = lead ? num(v(lead, c.budget)) : null;
      const dest = lead ? pickName(COUNTRY, text(v(lead, c.pod))) : null;
      if (!b || !dest) continue;
      const per = Math.round((b / g.length) * 100) / 100;
      const m = counts.get(dest) ?? new Map<number, number>(); m.set(per, (m.get(per) ?? 0) + g.length); counts.set(dest, m);
    }
    for (const [dest, m] of counts) usualBudget.set(dest, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  }
  for (const g of groups) {
    const n = g.length;
    // The row that carries the BL's money: the one with a budget, else a spend, else the first.
    const lead = g.find((r) => (num(v(r, c.budget)) ?? 0) > 0) ?? g.find((r) => (num(v(r, c.spentAed)) ?? 0) > 0) ?? g[0];
    const notes: Omit<Fix, "row">[] = [];
    const aedParts = [...cma, c.noatum, c.docs].reduce((a, h) => a + (num(v(lead, h)) ?? 0), 0);
    let insurance = num(v(lead, c.insurance)) ?? 0;
    const invAmount = num(v(lead, c.invAmount));
    // Insurance is 0.4% of the invoice per container in AED; a multiplier that does not match the BL's containers is corrected.
    if (insurance > 0 && invAmount) {
      const one = invAmount * 0.004 * SHEET_RATE;
      const k = Math.round(insurance / one);
      if (k >= 1 && Math.abs(insurance - one * k) < 1 && k !== n) {
        notes.push({ field: "Insurance", from: `${usd(insurance)} AED (${k} containers)`, to: `${usd(one * n)} AED (${n} containers)`, reason: `Insurance was worked out for ${k} containers but the BL has ${n}` });
        insurance = one * n;
      }
    }
    const barsan = num(v(lead, c.barsan)) ?? 0;
    const aed = aedParts + insurance;
    const spent = aed + barsan > 0 ? aed / SHEET_RATE + barsan : null;
    const budget = num(v(lead, c.budget));
    const hasInvoiceNo = [...cmaNo, c.noatumNo, c.barsanNo].some((h) => text(v(lead, h)));
    const hasCost = (barsan > 0 || [...cma, c.noatum].some((h) => (num(v(lead, h)) ?? 0) > 0));
    const status: CostStatus = budget && hasCost ? (hasInvoiceNo ? "Invoiced" : "Agreed rate, not invoiced yet") : "No cost recorded yet";
    const saving = status !== "No cost recorded yet" && budget && spent !== null ? budget - spent : null;
    const stated = num(v(lead, c.saving));
    if (stated !== null) sheetSaving += stated;
    // Explain any gap between the sheet's saving and the recomputed one.
    if (stated !== null && saving !== null && Math.abs(stated - saving) > 1) {
      const sheetSpentUsd = num(v(lead, c.spentUsd));
      const reasons: string[] = [];
      if (barsan > 0 && sheetSpentUsd !== null && sheetSpentUsd < barsan) reasons.push(`the forwarder's invoice of ${usd(barsan)} USD was left out of the total spent`);
      const docs = num(v(lead, c.docs)) ?? 0;
      if (barsan > 0 && docs > 0 && sheetSpentUsd !== null && Math.abs(sheetSpentUsd - (barsan + docs + insurance)) < 1) { reasons.push(`the ${usd(docs)} AED documents charge was added to the dollar cost as dollars`); docsAsUsd += n; docsAsUsdSum += saving - stated; }
      if (notes.some((x) => x.field === "Insurance")) reasons.push("insurance covered fewer containers than the BL holds");
      notes.push({ field: "Savings", from: `${usd(stated)} USD`, to: `${usd(saving)} USD`, reason: `Recomputed from the invoices: ${reasons.join("; ") || "the parts do not add up to the sheet's total"}` });
    }
    if (stated !== null && stated !== 0 && saving === null) notes.push({ field: "Savings", from: `${usd(stated)} USD`, to: "not counted", reason: "No freight cost recorded yet, so there is no saving to count" });
    const when = toMs(v(lead, c.ets)) ?? toMs(v(lead, c.ets0)) ?? toMs(v(lead, c.invDate));
    const dateSource = toMs(v(lead, c.ets)) ? "Sailing date" : toMs(v(lead, c.ets0)) ? "Planned sailing date" : toMs(v(lead, c.invDate)) ? "Invoice date" : "No date";
    const carrier = pickName(CARRIER, text(v(lead, c.line)));
    const forwarder = barsan > 0 || text(v(lead, c.barsanNo)) ? "Barsan" : (num(v(lead, c.noatum)) ?? 0) > 0 || text(v(lead, c.noatumNo)) ? "Noatum" : null;
    // A budget that differs from the one its destination uses everywhere else is worth a look (flagged, not changed).
    const dest = pickName(COUNTRY, text(v(lead, c.pod)));
    if (budget && dest) {
      const usual = usualBudget.get(dest);
      if (usual && Math.abs(budget / n - usual) > 1) notes.push({ field: "Budget", from: `${usd(budget / n)} USD per container`, to: "kept as typed", reason: `The other ${dest === "United States" ? "New York" : dest} containers have a budget of ${usual.toLocaleString("en-US", { maximumFractionDigits: 2 })} USD; this one may carry another lane's rate` });
    }
    if (saving !== null) counted += saving;
    {
      // The BL as the template holds it: typed amounts only, insurance from the cargo value when it follows the rule.
      const cargo = invAmount;
      const insured = insurance > 0;
      const ruleIns = insured && cargo ? cargo * 0.004 * SHEET_RATE * n : null;
      const invoiceNos = [...cmaNo, c.noatumNo, c.barsanNo].map((h) => text(v(lead, h))).filter((x): x is string => Boolean(x));
      const firstBl = g.map((r) => text(v(r, c.bl))).find(Boolean) ?? null;
      blList.push({
        sheetRow: lead.row, date: toMs(v(lead, c.ets)) ?? toMs(v(lead, c.ets0)), eta: toMs(v(lead, c.eta0)) ?? toMs(v(lead, c.eta)),
        etaRevised: (() => { const cur = toMs(v(lead, c.eta)), first = toMs(v(lead, c.eta0)); return cur !== null && first !== null && cur !== first ? cur : null; })(), arrival: null,
        customer: customerName(text(v(lead, c.customer))),
        destination: text(v(lead, c.pod)) ? titleWords(text(v(lead, c.pod))!) : null, pol: pickName(PORT, text(v(lead, c.pol))), carrier, forwarder, bl: firstBl, booking: text(v(lead, c.booking)),
        containers: n, containerNos: g.map((r) => text(v(r, c.container))).filter((x): x is string => Boolean(x)), product: text(v(lead, c.goods)), bmbInvoice: text(v(lead, c.invoice)),
        cargoValue: cargo, invoiceNos: invoiceNos.length ? [...new Set(invoiceNos)].join(", ") : null, budgetPerContainer: budget ? Math.round((budget / n) * 100) / 100 : null,
        carrierAed: cma.reduce((a, h) => a + (num(v(lead, h)) ?? 0), 0), noatumAed: num(v(lead, c.noatum)) ?? 0, docsAed: num(v(lead, c.docs)) ?? 0, insured,
        insuranceAed: insured && (ruleIns === null || Math.abs(ruleIns - insurance) > 0.5) ? insurance : null, forwarderUsd: barsan, note: null,
      });
    }
    byStatus[status].containers += n;
    if (saving !== null) byStatus[status].saving += saving;
    g.forEach((r, i) => {
      const booking = text(v(r, c.booking));
      // A container with neither a BL nor a booking number yet is a shipment of its own, named by its sheet row.
      const bl = text(v(r, c.bl)) ?? (booking ? `Booking ${booking}` : `Row ${r.row} · no BL yet`);
      out.push({
        sheetRow: r.row, line: `BMB-${r.row}`, bl, containers: n, container: text(v(r, c.container)), customer: customerName(text(v(r, c.customer))), goods: text(v(r, c.goods)),
        invoice: text(v(r, c.invoice)), pol: pickName(PORT, text(v(r, c.pol))), pod: text(v(r, c.pod)), country: pickName(COUNTRY, text(v(r, c.pod))), carrier, forwarder,
        date: toMs(v(r, c.ets)) ?? when, dateSource, eta: toMs(v(lead, c.eta0)) ?? toMs(v(lead, c.eta)),
        etaRevised: (() => { const cur = toMs(v(lead, c.eta)), first = toMs(v(lead, c.eta0)); return cur !== null && first !== null && cur !== first ? cur : null; })(), arrival: null, budgetUsd: budget ? budget / n : null, spentUsd: spent !== null && budget ? spent / n : spent !== null ? spent / n : null,
        savingUsd: saving === null ? null : saving / n, status, notes: i === 0 ? notes : [],
      });
    });
  }
  if (docsAsUsd) sheetNotes.push(`On ${docsAsUsd} containers the 326 AED documents charge is added to the dollar cost as dollars; recomputed in USD it is ${usd(326 / SHEET_RATE)}, which adds ${usd(docsAsUsdSum)} USD to the saving.`);
  return { blList, rows: out, sheetName: cleanText(sheet.name), sheetSaving, counted, bls: groups.length, containers: out.length, notes: sheetNotes, byStatus };
}

/** Other BMB sheets with money that are not savings, for the reconciliation. */
export function bmbOtherSheets(wb: ParsedWorkbook): Record<string, ColumnValue>[] {
  const out: Record<string, ColumnValue>[] = [];
  for (const s of wb.sheets) {
    const k = s.headers.map(hk);
    if (k.includes("difference") && k.includes("total spent")) {
      const h = s.headers[k.indexOf("difference")];
      const who = s.headers[k.indexOf("supplier")];
      // Rows naming a supplier; the totals line under the table has none.
      const lines = s.rows.filter((r) => num(r.cells[h] ?? null) !== null && (!who || text(r.cells[who] ?? null)));
      const total = lines.reduce((a, r) => a + (num(r.cells[h] ?? null) ?? 0), 0);
      out.push({ unit: BMB_UNIT, sheet: cleanText(s.name), rows: lines.length, sheet_savings: null, summary: null, duplicates: null, duplicate_savings: null, counted: 0, counted_savings: null, note: `Import shipments: freight and war-risk charges against the local clearance and transport cost (a difference of ${usd(total)} AED). It records costs, not savings, so it is not counted.` });
    }
  }
  return out;
}
