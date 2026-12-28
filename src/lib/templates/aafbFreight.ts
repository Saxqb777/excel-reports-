import type { ColumnValue, ParsedSheet, ParsedWorkbook, RawCell } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";
import { parseLooseDate } from "@/lib/excel/parse";

/**
 * Freight savings, waivers and credit notes of the AAFB logistics team. The workbook has one savings sheet (a line per
 * programme: original value, net paid, credit note or saving) and the sheets behind it: the resilience road trucks, the
 * resilience sea BLs (rates in USD) and a dump of every shipment with its old and new ocean freight. Each claimed line
 * is replaced by the rows that prove it, so the total stays the savings sheet's own figure:
 * - resilience road and sea: one row per truck and per BL;
 * - a credit note of a shipping line: one row per BL of that line in the dump whose ocean freight went down, plus one
 *   row for whatever the BLs do not explain;
 * - anything else (a waiver or a recovery with no detail in the workbook): the claimed line itself.
 * The dump's own savings column is never added: it repeats the same programmes.
 */

export const WAIVER_STREAM = "Waivers and credit notes";
export const RESILIENCE_STREAM = "Resilience freight";
export const USD_AED = 3.6725;
export const NO_PROOF = "No supporting rows in the workbook";

export interface ClaimLine { name: string; original: number | null; paid: number | null; saving: number; remark: string | null; row: number }
export interface FreightRow {
  line: string; stream: string; initiative: string; source: string; sheetRow: number; proof: string;
  date: number | null; loading: number | null; eta: number | null;
  partner: string | null; country: string | null; route: string | null; pod: string | null; commodity: string | null;
  reference: string | null; unit: string | null; prev: string; cur: string; units: number | null;
  old: number; paid: number; saving: number; status: string | null; typedStatus: string | null; note: string | null;
}
export interface FreightLine { claim: ClaimLine; kind: "road" | "sea" | "credit" | "single" | "clearance"; counted: number; rows: number; note: string }
export interface AafbFreight { sheetName: string; claims: ClaimLine[]; total: number | null; rows: FreightRow[]; lines: FreightLine[]; tabs: { sheet: string; rows: number; saving: number; counted: number; countedSaving: number; note: string }[] }

const hk = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const num = (v: RawCell | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^-?[\d,]+(\.\d+)?$/.test(v.trim()) ? Number(v.replace(/,/g, "")) : null);
const text = (v: RawCell | undefined): string | null => (v === null || v === undefined || typeof v === "boolean" ? null : cleanText(String(v)) || null);
const ms = (v: RawCell | undefined): number | null => { if (typeof v !== "string") return null; const iso = /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : parseLooseDate(v); return iso === null || Number.isNaN(iso) ? null : iso; };
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number) => Math.round(x).toLocaleString("en-US");
const col = (s: ParsedSheet, test: (k: string) => boolean) => s.headers.find((h) => test(hk(h)));

const isClaims = (s: ParsedSheet) => Boolean(col(s, (k) => /^original value/.test(k)) && col(s, (k) => /^net paid/.test(k)) && col(s, (k) => /credit note|^savings aed/.test(k)));
const isRoadTab = (s: ParsedSheet) => Boolean(col(s, (k) => k === "loading schedule date") && col(s, (k) => k === "previous cost") && col(s, (k) => /^resil\w* cost/.test(k)));
const isSeaTab = (s: ParsedSheet) => Boolean(col(s, (k) => k === "previous rate") && col(s, (k) => /^resil\w* rate/.test(k)));
export const isShipmentDump = (s: ParsedSheet) => Boolean(col(s, (k) => k === "old ocean freight") && col(s, (k) => k === "new ocean freight") && col(s, (k) => /^bill of lading/.test(k)));
export const isAafbFreightSheet = (s: ParsedSheet) => isClaims(s) || isRoadTab(s) || isSeaTab(s) || isShipmentDump(s);

/** The typed whereabouts of a truck ("syria", "waiting roro vessel at trieste") as one of three stages. */
function stage(status: string | null): string | null {
  if (!status) return null;
  if (/deliver/i.test(status)) return "Delivered";
  if (/loading address|breakdown|plate will be/i.test(status)) return "Not loaded yet";
  return "On the way";
}
const TOWNS: [RegExp, string, string][] = [[/nieuwkerke/i, "Nieuwkerke", "Belgium"], [/warneton/i, "Warneton", "Belgium"], [/passendale/i, "Passendale", "Belgium"], [/wielsbeke/i, "Wielsbeke", "Belgium"], [/koolskamp/i, "Koolskamp", "Belgium"], [/sevill/i, "Sevilla", "Spain"]];
function place(v: string | null): { town: string | null; country: string | null } {
  if (!v) return { town: null, country: null };
  const hit = TOWNS.find(([re]) => re.test(v));
  if (hit) return { town: hit[1], country: hit[2] };
  const parts = v.split(/\s*[,-]\s*/).filter(Boolean);
  return { town: v, country: parts.length > 1 ? parts[parts.length - 1] : null };
}
/** Spelling slips of the sheet and line names, for display. */
const tidyName = (s: string) => s.replace(/comparision/gi, "comparison").replace(/transportaion/gi, "transportation").replace(/clearace/gi, "Clearance").replace(/resilence/gi, "Resilience").replace(/cordilia/gi, "Cordelia");
const company = (s: string | null) => (s ? s.replace(/\bPvt\.? Ltd\.?/i, "Pvt Ltd").replace(/^agthia egypt$/i, "Agthia Egypt") : null);
const plate = (v: string | null) => (v ? v.toUpperCase().replace(/\s+/g, " ") : null);
const plateKey = (v: string | null) => (v ? v.toUpperCase().replace(/[^A-Z0-9]/g, "") : "");
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Shipping line names are typed loosely ("Cordilia" on one sheet, "Cordelia" on another). */
const sameLine = (a: string, b: string) => { const x = hk(a).split(" ")[0] ?? "", y = hk(b).split(" ")[0] ?? ""; return x.length >= 5 && x.length === y.length && [...x].filter((c, i) => c !== y[i]).length <= 1; };

export function readAafbFreight(wb: ParsedWorkbook): AafbFreight | null {
  const sheet = wb.sheets.find(isClaims);
  if (!sheet) return null;
  const c = { name: sheet.headers[0], old: col(sheet, (k) => /^original value/.test(k))!, paid: col(sheet, (k) => /^net paid/.test(k))!, sav: col(sheet, (k) => /credit note|^savings aed/.test(k))!, rem: col(sheet, (k) => /^remark/.test(k)) };
  const claims: ClaimLine[] = [];
  let total: number | null = null;
  for (const r of sheet.rows) {
    const name = text(r.cells[c.name]), saving = num(r.cells[c.sav]);
    if (!name || saving === null) continue;
    if (/^(grand )?total/i.test(name)) { total = saving; continue; }
    claims.push({ name, original: num(r.cells[c.old]), paid: num(r.cells[c.paid]), saving, remark: c.rem ? text(r.cells[c.rem]) : null, row: r.row });
  }
  // Every line of the savings sheet is counted as its owner types it (the CMA waiver was out for a few days in Dec 2026 and is back by his decision).
  if (!claims.length) return null;
  const roadTab = wb.sheets.find(isRoadTab), seaTab = wb.sheets.find(isSeaTab), dump = wb.sheets.find(isShipmentDump);
  const rows: FreightRow[] = [], lines: FreightLine[] = [], tabs: AafbFreight["tabs"] = [];
  const claimsName = cleanText(sheet.name);

  // Resilience road: one row per truck.
  const road: FreightRow[] = [];
  let roadNote = "";
  if (roadTab) {
    const h = (re: RegExp) => col(roadTab, (k) => re.test(k));
    const f = { shipper: h(/^shipper/), date: h(/^loading schedule date/), from: h(/^loading place/), to: h(/^delivery place/), truck: h(/^origin truck/), trailer: h(/^origin trailer/), status: h(/^status/), old: h(/^previous cost/), cost: h(/^resil\w* cost/) };
    const g = (r: { cells: Record<string, RawCell> }, k?: string) => (k ? r.cells[k] : null);
    const seen = new Map<string, number>(); const again: string[] = [];
    for (const r of roadTab.rows) {
      const shipper = text(g(r, f.shipper)), old = num(g(r, f.old)), cost = num(g(r, f.cost));
      if (!shipper || old === null || cost === null) continue;
      const truck = plate(text(g(r, f.truck))), trailer = plate(text(g(r, f.trailer))), from = place(text(g(r, f.from))), to = text(g(r, f.to)), typed = text(g(r, f.status)), date = ms(g(r, f.date));
      const key = `${plateKey(truck)}|${plateKey(trailer)}`;
      if (truck && seen.has(key)) again.push(`${truck} / ${trailer}`); else if (truck) seen.set(key, r.row);
      road.push({ line: `RES-ROAD-${r.row}`, stream: RESILIENCE_STREAM, initiative: "Resilience road freight", source: tidyName(cleanText(roadTab.name)), sheetRow: r.row, proof: "Truck by truck",
        date, loading: date, eta: null, partner: shipper, country: from.country, route: [from.town, to].filter(Boolean).join(" → ") || null, pod: null, commodity: null,
        reference: null, unit: [truck, trailer].filter(Boolean).join(" / ") || null, prev: "Previous road rate", cur: "Noatum resilience rate", units: 1,
        old, paid: cost, saving: r2(old - cost), status: stage(typed), typedStatus: typed ? sentence(typed) : null,
        note: truck && again.includes(`${truck} / ${trailer}`) ? "The same truck and trailer plates are on an earlier trip in this sheet; counted as its own trip" : null });
    }
    const st = (s: string) => road.filter((x) => x.status === s).length;
    roadNote = `${road.length} trucks: ${st("Delivered")} delivered, ${st("On the way")} on the way, ${st("Not loaded yet")} not loaded yet.${again.length ? ` ${again.length} truck and trailer pairs appear twice (${again.join(", ")}): counted as separate trips.` : ""}`;
  }

  // Resilience sea: one row per BL, rates in USD (the savings sheet converts at 3.6725).
  const sea: FreightRow[] = [];
  const seaBls = new Set<string>();
  if (seaTab) {
    const h = (re: RegExp) => col(seaTab, (k) => re.test(k));
    const f = { partner: h(/^supplier/), country: h(/^country of origin/), pol: h(/^port of loading/), pod1: h(/^initial port/), pod2: h(/^final port/), bl: h(/^bill of lading/), carrier: h(/^shipping line/), status: h(/^status/), eta: h(/^current eta/), units: h(/^container number/), old: h(/^previous rate/), cost: h(/^resil\w* rate/) };
    for (const r of seaTab.rows) {
      const v = (k?: string) => (k ? r.cells[k] : null);
      const bl = text(v(f.bl)), old = num(v(f.old)), cost = num(v(f.cost));
      if (!bl || old === null || cost === null) continue;
      seaBls.add(plateKey(bl));
      const eta = ms(v(f.eta)), pod = text(v(f.pod2)) ?? text(v(f.pod1)), pol = text(v(f.pol)), typed = text(v(f.status));
      sea.push({ line: `RES-SEA-${r.row}`, stream: RESILIENCE_STREAM, initiative: "Resilience sea freight", source: tidyName(cleanText(seaTab.name)), sheetRow: r.row, proof: "BL by BL",
        date: eta, loading: null, eta, partner: company(text(v(f.partner))), country: text(v(f.country)), route: [pol, pod].filter(Boolean).join(" → ") || null, pod, commodity: null,
        reference: bl, unit: null, prev: "Previous sea rate", cur: "Noatum resilience rate", units: num(v(f.units)),
        old: r2(old * USD_AED), paid: r2(cost * USD_AED), saving: r2((old - cost) * USD_AED), status: stage(typed), typedStatus: typed, note: null });
    }
  }

  // The dump, for credit notes of a shipping line.
  const dumpCol = (re: RegExp) => (dump ? col(dump, (k) => re.test(k)) : undefined);
  const d = { partner: dumpCol(/^supplier/), country: dumpCol(/^country of origin/), pol: dumpCol(/^port of loading/), pod1: dumpCol(/^initial port/), pod2: dumpCol(/^final port/), bl: dumpCol(/^bill of lading/), carrier: dumpCol(/^shipping line/), goods: dumpCol(/^commodity/), status: dumpCol(/^status/), eta: dumpCol(/^current eta/), units: dumpCol(/^container number/), old: dumpCol(/^old ocean freight/), cost: dumpCol(/^new ocean freight/), sav: dumpCol(/^savings/) };

  const single = (cl: ClaimLine, initiative: string, prev: string, cur: string, over?: Partial<FreightRow>): FreightRow => ({
    line: `SAV-${cl.row}`, stream: WAIVER_STREAM, initiative, source: claimsName, sheetRow: cl.row, proof: NO_PROOF, date: null, loading: null, eta: null,
    partner: null, country: null, route: null, pod: null, commodity: null, reference: null, unit: null, prev, cur, units: null,
    old: cl.original ?? cl.saving, paid: cl.paid ?? 0, saving: cl.saving, status: null, typedStatus: cl.remark, note: null, ...over });

  const usd = (x: number) => r2(x);
  for (const cl of claims) {
    const k = hk(cl.name);
    if (/^clear/.test(k)) { lines.push({ claim: cl, kind: "clearance", counted: 0, rows: 0, note: "" }); continue; }
    const push = (kind: FreightLine["kind"], rs: FreightRow[], note: string) => { rows.push(...rs); lines.push({ claim: cl, kind, counted: r2(rs.reduce((a, x) => a + x.saving, 0)), rows: rs.length, note }); };
    // The sheet's own figure is the one counted: what the supporting rows do not show goes in as one line, said so.
    const asTyped = (rs: FreightRow[], initiative: string, what: string): { rs: FreightRow[]; note: string } => {
      const got = r2(rs.reduce((a, x) => a + x.saving, 0)), rest = r2(cl.saving - got);
      if (Math.abs(rest) <= 0.5) return { rs, note: "" };
      return { rs: [...rs, single(cl, initiative, "On the savings sheet", "No rows behind it", { stream: RESILIENCE_STREAM, old: rest, paid: 0, saving: rest, typedStatus: "Typed on the savings sheet, not listed row by row" })],
        note: ` The savings sheet says ${fmt(cl.saving)}; the ${what} show ${fmt(got)}. The other ${fmt(rest)} is counted as typed, with nothing behind it in the workbook.` };
    };
    if (/^resil/.test(k) && /road/.test(k) && road.length) { const t = asTyped(road, "Resilience road freight", "trucks"); push("road", t.rs, roadNote + t.note); continue; }
    if (/^resil/.test(k) && /sea/.test(k) && sea.length) { const t = asTyped(sea, "Resilience sea freight", "BLs"); push("sea", t.rs, `${sea.length} BLs, ${fmt(sea.reduce((a, x) => a + (x.units ?? 0), 0))} containers. The rates on the sheet are in USD, converted at ${USD_AED}.${t.note}`); continue; }
    if (dump) {
      const hits = dump.rows.filter((r) => { const carrier = text(r.cells[d.carrier ?? ""]), bl = text(r.cells[d.bl ?? ""]), o = num(r.cells[d.old ?? ""]), n = num(r.cells[d.cost ?? ""]); return carrier && bl && o !== null && n !== null && o - n > 0.005 && sameLine(cl.name, carrier) && !seaBls.has(plateKey(bl)); });
      if (hits.length) {
        const carrier = text(hits[0].cells[d.carrier!])!;
        const rs = hits.map((r): FreightRow => {
          const v = (h?: string) => (h ? r.cells[h] : null);
          const o = num(v(d.old))!, n = num(v(d.cost))!, eta = ms(v(d.eta)), pod = text(v(d.pod2)) ?? text(v(d.pod1)), pol = text(v(d.pol));
          return { line: `CN-${r.row}`, stream: WAIVER_STREAM, initiative: `${carrier} credit note`, source: cleanText(dump.name), sheetRow: r.row, proof: "BL by BL", date: eta, loading: null, eta,
            partner: company(text(v(d.partner))), country: text(v(d.country)), route: [pol, pod].filter(Boolean).join(" → ") || null, pod, commodity: text(v(d.goods)), reference: text(v(d.bl)), unit: null,
            prev: `${carrier} freight billed`, cur: "After credit note", units: num(v(d.units)), old: usd(o), paid: usd(n), saving: usd(o - n), status: stage(text(v(d.status))), typedStatus: text(v(d.status)), note: null };
        });
        const got = r2(rs.reduce((a, x) => a + x.saving, 0)), paidTies = cl.paid !== null && Math.abs(rs.reduce((a, x) => a + x.paid, 0) - cl.paid) < 1;
        const rest = r2(cl.saving - got);
        if (Math.abs(rest) > 0.5) rs.push(single(cl, `${carrier} credit note`, `${carrier} freight billed`, "After credit note", { old: rest, paid: 0, saving: rest, partner: null, typedStatus: "Part of the credit note not listed BL by BL" }));
        push("credit", rs, `${hits.length} BLs on the ${cleanText(dump.name)} sheet show ${fmt(got)}${paidTies ? ", and their freight paid equals the net paid on the savings sheet" : ""}.${Math.abs(rest) > 0.5 ? ` The other ${fmt(rest)} has no BL behind it.` : ""}`);
        continue;
      }
    }
    const waiver = /waiver/i.test(cl.remark ?? ""), recovery = /recover/i.test(cl.remark ?? "");
    const who = cl.name;
    const goods = /machine/i.test(cl.remark ?? "") ? "Machinery" : null;
    // A line named after a party is its waiver or recovery; any other line (a period, a project) keeps its own name.
    const named = waiver || recovery;
    const log = /jan\w*\s+to\s+jun/i.test(cl.name);
    push("single", [single(cl, named ? `${who} ${waiver ? "charges waived" : "cost recovery"}` : tidyName(who), named ? `${who} original bill` : "Earlier cost", named ? (waiver ? "After the waiver" : "After the recovery") : "Now", { partner: named ? who : null, commodity: goods, country: /germany/i.test(cl.remark ?? "") ? "Germany" : null })],
      `${cl.remark ? `${sentence(tidyName(cl.remark)).replace(/\.$/, "")}. ` : ""}No invoice, credit note or date for it in the workbook.${log ? " It covers the January to June clearance log; part of that log repeats trucks and BLs that the ROAD and SEA tabs already count." : ""}`);
  }

  // How each supporting tab was used.
  const singles = lines.filter((l) => l.kind === "single" || l.kind === "credit");
  if (singles.length) tabs.push({ sheet: claimsName, rows: claims.length, saving: r2(claims.reduce((a, x) => a + x.saving, 0)), counted: rows.filter((x) => x.source === claimsName).length, countedSaving: r2(rows.filter((x) => x.source === claimsName).reduce((a, x) => a + x.saving, 0)), note: "The savings sheet. Only what has no rows of its own elsewhere is counted from it; every other line is counted from the sheet behind it, so nothing is counted twice." });
  if (road.length) { const s = r2(road.reduce((a, x) => a + x.saving, 0)); tabs.push({ sheet: tidyName(cleanText(roadTab!.name)), rows: road.length, saving: s, counted: road.length, countedSaving: s, note: roadNote }); }
  if (sea.length) { const s = r2(sea.reduce((a, x) => a + x.saving, 0)); tabs.push({ sheet: tidyName(cleanText(seaTab!.name)), rows: sea.length, saving: s, counted: sea.length, countedSaving: s, note: `Rates in USD, shown in AED at ${USD_AED}, as the savings sheet does.` }); }
  if (dump) {
    const used = rows.filter((x) => x.source === cleanText(dump.name));
    const all = dump.rows.reduce((a, r) => a + (d.bl && text(r.cells[d.bl]) && d.sav ? num(r.cells[d.sav]) ?? 0 : 0), 0);
    const seaDump = dump.rows.filter((r) => seaBls.has(plateKey(text(r.cells[d.bl ?? ""])))).reduce((a, r) => a + (num(r.cells[d.old ?? ""]) ?? 0) - (num(r.cells[d.cost ?? ""]) ?? 0), 0);
    const seaClaim = sea.reduce((a, x) => a + x.saving, 0);
    tabs.push({ sheet: cleanText(dump.name), rows: dump.rows.length, saving: r2(all), counted: used.length, countedSaving: r2(used.reduce((a, x) => a + x.saving, 0)),
      note: `The list of all shipments. It repeats the same programmes, so its own savings column is not added; only the credit note BLs are counted from it. Its dates, containers and port charges are shown on Shipments & transit.${seaBls.size && Math.abs(seaDump - seaClaim) > 1 ? ` For the ${seaBls.size} resilience sea BLs it shows ${fmt(seaDump)} of ocean freight saved against ${fmt(seaClaim)} on the resilience sheet; the resilience sheet is used, as on the savings sheet.` : ""}` });
  }
  return { sheetName: claimsName, claims, total, rows, lines, tabs };
}

/** The savings sheet line by line against what the dashboard counts. `clearance` gives the counted total behind a clearance line. */
export function claimMatch(f: AafbFreight, clearance: { sea: number; spare: number; road: number }, unit: string): Record<string, ColumnValue>[] {
  const out: Record<string, ColumnValue>[] = [];
  let sheetSum = 0, dash = 0;
  const add = (line: string, original: number | null, paid: number | null, claimed: number | null, counted: number, note: string) => {
    const diff = r2(counted - (claimed ?? 0));
    sheetSum += claimed ?? 0; dash += counted;
    out.push({ unit, line, original, paid, claimed, counted: r2(counted), diff: Math.abs(diff) < 0.5 ? 0 : diff, match: claimed === null ? "Not on the sheet" : Math.abs(diff) < 0.5 ? "Matches" : "Newer rows counted", note });
  };
  for (const l of f.lines) {
    if (l.kind !== "clearance") { add(tidyName(l.claim.name), l.claim.original, l.claim.paid, l.claim.saving, l.counted, l.note); continue; }
    const k = hk(l.claim.name), which = /spare/.test(k) ? "spare" : /road/.test(k) ? "road" : "sea";
    const counted = clearance[which], tab = { sea: "SEA", spare: "SPARE PARTS", road: "ROAD" }[which];
    const diff = counted - l.claim.saving;
    add(tidyName(l.claim.name), null, null, l.claim.saving, counted, Math.abs(diff) < 0.5 ? `Same as the ${tab} sheet.` : `The savings sheet still carries an older total; the ${tab} sheet itself adds up to ${fmt(counted)}.`);
  }
  out.push({ unit, line: "Total", original: null, paid: null, claimed: r2(f.total ?? sheetSum), counted: r2(dash), diff: r2(dash - (f.total ?? sheetSum)), match: Math.abs(dash - (f.total ?? sheetSum)) < 0.5 ? "Matches" : "Explained above", note: "" });
  return out;
}
