import type { ColumnValue, ParsedSheet, ParsedWorkbook, RawCell } from "@/lib/schema/types";
import { cleanText } from "@/lib/schema/types";
import { BMB_UNIT } from "./bmb";
import { ALFOAH_UNIT } from "./alfoah";

/**
 * One-off savings of the units ("General Savings": BU, source of saving, amount, remarks; a second tab holds the
 * forecast). Each line is typed by hand with no shipment list behind it, so it is shown as typed:
 * - lines on the savings tab count as savings of their unit;
 * - lines on a forecast tab are expected, never counted;
 * - BMB's export sea freight line repeats the saving the BMB tracker already proves container by container: listed, not counted.
 * Subtotals (rows without a unit) are never read, only compared.
 */
export const OTHER_STREAM = "Other savings";
export const TREATMENT = { counted: "Counted", repeat: "Already counted in export freight", forecast: "Forecast, not saved yet" } as const;
export interface OtherLine { line: string; unit: string; title: string; detail: string | null; amount: number; treatment: string; sheet: string; row: number }

const hk = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const col = (s: ParsedSheet, re: RegExp) => s.headers.find((h) => re.test(hk(h)));
const text = (v: RawCell | undefined) => (typeof v === "string" ? cleanText(v) || null : typeof v === "number" ? String(v) : null);
const isForecast = (s: ParsedSheet) => /for\w*cast/i.test(s.name);
export const isOtherSavingsSheet = (s: ParsedSheet) => Boolean(col(s, /^(bu|business unit)$/) && col(s, /^source of saving/) && col(s, /^(actual|expected|forecast)? ?saved|^savings? ?(in )?aed/));

/** Spelling slips of the sheet, and spacing. */
const tidy = (s: string) => {
  const t = s.replace(/clera?n?ce\b/gi, "clearance").replace(/\bfright\b/gi, "freight").replace(/\brecived\b/gi, "received").replace(/\bforcast\b/gi, "forecast").replace(/\bhelmann\b/gi, "Hellmann").replace(/\s+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const n0 = (x: number) => Math.round(x).toLocaleString("en-US");

/** The lines known so far, as short names with their own words behind them; anything else keeps the sheet's text. */
const NAMES: { re: RegExp; title: string; detail?: (src: string, remark: string | null) => string | null }[] = [
  { re: /palm tree/i, title: "Palm trees by air to China", detail: () => "Aramex rate compared with Noatum" },
  { re: /land transport/i, title: "Truck clearance fee", detail: (s) => { const f = s.match(/(\d+)\s*-\s*(\d+)/), t = s.match(/(\d+)\s*trucks/i); return f && t ? `${t[1]} trucks × AED ${Number(f[1]) - Number(f[2])} (agent fee ${f[1]} → ${f[2]})` : null; } },
  { re: /pakistan dates/i, title: "Pakistan dates import", detail: (s) => { const c = s.match(/(\d+)\s*container/i); return `${c ? `${c[1]} containers ` : ""}under the resilience programme, compared with the war risk charge`.trim(); } },
  { re: /hell?mann\s+additional/i, title: "Hellmann credit note", detail: () => "Credit note received for additional charges" },
  { re: /pc material/i, title: "PC material for Al Bayan", detail: (_, r) => { const f = r?.match(/AED\s*([\d,]+)/i), c = r?.match(/:\s*([\d,]+)\s*\//), p = r?.match(/\$\s*(\d+)/); return f && c && p ? `Freight AED ${n0(Number(f[1].replace(/,/g, "")))} and clearance and transport AED ${n0(Number(c[1].replace(/,/g, "")))}, against USD ${p[1]} per ton given to procurement` : null; } },
  { re: /export sea fr\w+ savings/i, title: "Export sea freight", detail: () => "Compared with Hellmann; already on the Export freight page" },
  { re: /duty savings/i, title: "Ajman port duty", detail: (s) => { const p = s.match(/([\d.]+)\s*%/); return p ? `${p[1]}% duty saved` : null; } },
  { re: /transport rebate/i, title: "Ajman port transport rebate", detail: () => "Rebate received on port transport" },
  { re: /import cl\w+ce/i, title: "Import clearance", detail: (s) => { const m = s.match(/(\d+)\s*shipments?\s*x\s*(\d+)/i); return m ? `${m[1]} shipments × AED ${m[2]}` : null; } },
  { re: /^export fr\w+ savings/i, title: "Export freight, Dec 2026 to Feb 2027", detail: () => "300 × AED 1,500 (CNF, CIF and FOB sea freight)" },
];
/** Names in the order cards show them, per unit. */
export const OTHER_NAMES: Record<string, string[]> = {
  [ALFOAH_UNIT]: ["Pakistan dates import", "PC material for Al Bayan", "Palm trees by air to China", "Truck clearance fee", "Hellmann credit note"],
  [BMB_UNIT]: ["Ajman port duty", "Truck clearance fee", "Import clearance", "Ajman port transport rebate"],
};
const unitName = (v: string) => (/foah/i.test(v) ? ALFOAH_UNIT : /^bmb/i.test(v) ? BMB_UNIT : /^(aafb|al ain)/i.test(v) ? "Al Ain Food" : v);
const code = (u: string) => (u === ALFOAH_UNIT ? "ALF" : u === BMB_UNIT ? "BMB" : u.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4));

export function readOtherSavings(wb: ParsedWorkbook): OtherLine[] {
  const out: OtherLine[] = [];
  for (const s of wb.sheets.filter(isOtherSavingsSheet)) {
    const c = { bu: col(s, /^(bu|business unit)$/)!, src: col(s, /^source of saving/)!, amt: col(s, /^(actual|expected|forecast)? ?saved|^savings? ?(in )?aed/)!, rem: col(s, /^remark/) };
    const forecast = isForecast(s);
    for (const r of s.rows) {
      const bu = text(r.cells[c.bu]), src = text(r.cells[c.src]), amount = r.cells[c.amt], remark = c.rem ? text(r.cells[c.rem]) : null;
      if (!bu || !src || typeof amount !== "number") continue;
      const unit = unitName(bu), known = NAMES.find((x) => x.re.test(src));
      const repeat = !forecast && unit === BMB_UNIT && known?.title === "Export sea freight";
      out.push({ line: `${forecast ? "FC" : "GEN"}-${code(unit)}-${r.row}`, unit, title: known?.title ?? tidy(src), detail: known?.detail?.(src, remark) ?? (remark ? tidy(remark) : known ? tidy(src) : null),
        amount, treatment: forecast ? TREATMENT.forecast : repeat ? TREATMENT.repeat : TREATMENT.counted, sheet: tidy(cleanText(s.name)), row: r.row });
    }
  }
  return out;
}

/** One reconciliation line per unit and tab. `part` keeps them apart from the unit's own workbook when files are merged. */
export function otherRecon(lines: OtherLine[]): Record<string, ColumnValue>[] {
  const keys = [...new Set(lines.map((l) => `${l.unit}|${l.sheet}`))];
  return keys.map((k) => {
    const ls = lines.filter((l) => `${l.unit}|${l.sheet}` === k), counted = ls.filter((l) => l.treatment === TREATMENT.counted), rep = ls.filter((l) => l.treatment === TREATMENT.repeat);
    const sum = (x: OtherLine[]) => x.reduce((a, l) => a + l.amount, 0);
    const note = ls[0].treatment === TREATMENT.forecast ? "Expected savings: shown as a forecast, never counted."
      : `One amount per saving, typed by hand, with no shipment list behind it.${rep.length ? ` ${rep[0].title} (${n0(sum(rep))} AED) is not counted here: the Export freight page already counts that saving container by container.` : ""}`;
    return { unit: ls[0].unit, part: OTHER_STREAM, sheet: ls[0].sheet, rows: ls.length, sheet_savings: sum(ls), summary: null, duplicates: rep.length || null, duplicate_savings: rep.length ? sum(rep) : null, counted: counted.length, counted_savings: sum(counted), note };
  });
}
