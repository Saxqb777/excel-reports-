import { nanoid } from "nanoid";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db/client";
import { auxSheetsFor, pickSheet, readWorkbook } from "@/lib/ingest";
import { diffSchema, inferField, buildValueMap, type SchemaDiff } from "@/lib/schema/infer";
import { buildSnapshot } from "@/lib/schema/normalize";
import type { AuxSheet, Field, ParsedSheet, RawCell, RawRow, SchemaMap } from "@/lib/schema/types";
import { storeFile, type StoredFile } from "@/lib/storage/files";
import { sha256 } from "@/lib/ingest";
import { getProjectById, rebuildSnapshot, schemaHash, toUploadSummary, type ProjectSummary } from "./projects";
import { augmentLayoutForNewMeasures } from "@/lib/dashboard/augment";
import { cadenceOf, monthLabelOf, uploadMonth, type Cadence } from "@/lib/dashboard/cadence";
export { cadenceOf, type Cadence };

/** How the user decided to treat each header the schema did not recognise. */
export type HeaderMapping = Record<string, "new" | "ignore" | string>;

export interface DiffPayload {
  matched: { fieldId: string; label: string; header: string; how: SchemaDiff["matched"][number]["how"] }[];
  missing: { fieldId: string; label: string; source: string }[];
  added: { header: string; samples: string[]; suggestedType: string }[];
  sheet: string;
  rows: number;
  needsConfirmation: boolean;
}

export function describeDiff(diff: SchemaDiff, sheet: ParsedSheet): DiffPayload {
  const statsByHeader = new Map(sheet.stats.map((s) => [s.header, s]));
  const added = diff.added.map((h) => {
    const st = statsByHeader.get(h);
    const f = st ? inferField(st, sheet.rows.length, new Set()) : null;
    return { header: h, samples: st?.samples.slice(0, 4) ?? [], suggestedType: f ? `${f.type} · ${f.role}` : "unknown" };
  });
  const needsConfirmation = diff.missing.some((f) => !f.optional) || diff.added.length > 0 || diff.matched.some((m) => m.how === "fuzzy");
  return {
    matched: diff.matched.map((m) => ({ fieldId: m.field.id, label: m.field.label, header: m.header, how: m.how })),
    missing: diff.missing.map((f) => ({ fieldId: f.id, label: f.label, source: f.source ?? "" })),
    added, sheet: sheet.name, rows: sheet.rows.length, needsConfirmation,
  };
}

/** Applies confirmed decisions to a schema map: aliases for renamed headers, new fields for new headers. */
export function applyMapping(schemaMap: SchemaMap, diff: SchemaDiff, sheet: ParsedSheet, mapping: HeaderMapping): SchemaMap {
  const fields: Field[] = schemaMap.fields.map((f) => ({ ...f }));
  const byId = new Map(fields.map((f) => [f.id, f]));
  for (const m of diff.matched) {
    if (m.how === "exact") continue;
    const f = byId.get(m.field.id);
    if (!f) continue;
    const aliases = new Set(f.aliases ?? []);
    if (f.source && f.source !== m.header) aliases.add(f.source);
    f.source = m.header;
    aliases.delete(m.header);
    f.aliases = [...aliases];
  }
  for (const m of diff.missing) { const f = byId.get(m.id); if (f) f.optional = true; }
  const ids = new Set(fields.map((f) => f.id));
  for (const header of diff.added) {
    const decision = mapping[header] ?? "new";
    if (decision === "ignore") continue;
    const st = sheet.stats.find((s) => s.header === header);
    if (!st) continue;
    if (decision === "new") {
      const f = inferField(st, sheet.rows.length, ids);
      if (f.role === "dimension" && f.type === "string") f.valueMap = buildValueMap(sheet.rows.map((r) => r.cells[header]), f.allowedValues);
      fields.push(f);
    } else {
      const target = byId.get(decision);
      if (target) {
        const aliases = new Set(target.aliases ?? []);
        if (target.source) aliases.add(target.source);
        aliases.delete(header);
        target.source = header;
        target.aliases = [...aliases];
        target.optional = false;
      }
    }
  }
  return { ...schemaMap, version: schemaMap.version + 1, fields };
}

export interface AddUploadInput { project: ProjectSummary; buffer: Buffer; fileName: string; uploadedBy: string; mapping?: HeaderMapping; confirm: boolean; /** Already stored (a large file the browser put into Blob itself). */ stored?: StoredFile }

/** What a monthly upload did: the months it brought, which of those replaced existing rows, and the month the dashboard was expecting. */
export interface MonthMerge { months: string[]; added: string[]; replaced: string[]; kept: string[]; expected: string | null; rows: number; previousRows: number }

export type AddUploadResult =
  | { status: "needs-confirmation"; diff: DiffPayload }
  | { status: "confirm-month"; months: MonthMerge }
  | { status: "created"; uploadId: string; versionNo: number; rows: number; excluded: number; schemaChanged: boolean; diff: DiffPayload; months?: MonthMerge; units?: UnitMergeInfo };

const monthKey = (cells: Record<string, RawCell>, header: string): number | null => { const v = cells[header]; const t = typeof v === "string" ? Date.parse(v) : typeof v === "number" ? v : NaN; return Number.isNaN(t) ? null : Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), 1); };
const monthName = monthLabelOf;

/** Rows kept from the current version plus the incoming months, in month order; incoming months replace their existing rows. */
export function mergeByMonth(current: RawRow[], incoming: RawRow[], cadence: Cadence): { rows: RawRow[]; info: MonthMerge } {
  const incomingMonths = new Set(incoming.map((r) => monthKey(r.cells, cadence.dateHeader)).filter((k): k is number => k !== null));
  const kept = current.filter((r) => { const k = monthKey(r.cells, cadence.dateHeader); return k === null ? false : !incomingMonths.has(k); });
  const existingMonths = new Set(current.map((r) => monthKey(r.cells, cadence.dateHeader)).filter((k): k is number => k !== null));
  const latest = existingMonths.size ? Math.max(...existingMonths) : null;
  const sorted = [...kept, ...incoming].sort((a, b) => (monthKey(a.cells, cadence.dateHeader) ?? 0) - (monthKey(b.cells, cadence.dateHeader) ?? 0) || a.row - b.row);
  const rows = sorted.map((r, i) => ({ row: i + 2, cells: r.cells }));
  const months = [...incomingMonths].sort((a, b) => a - b).map(monthName);
  return {
    rows,
    info: {
      months, added: [...incomingMonths].filter((k) => !existingMonths.has(k)).sort((a, b) => a - b).map(monthName), replaced: [...incomingMonths].filter((k) => existingMonths.has(k)).sort((a, b) => a - b).map(monthName),
      kept: [...existingMonths].filter((k) => !incomingMonths.has(k)).sort((a, b) => a - b).map(monthName), expected: uploadMonth(latest)?.label ?? null, rows: rows.length, previousRows: current.length,
    },
  };
}

/**
 * Business units kept side by side in one project (settings.unitMerge): each unit has its own workbook, and a file
 * replaces only the rows of the units it holds; the other units' rows are kept. Rows stored before the project had
 * units carry no unit and belong to `default`.
 */
export interface UnitMerge { header: string; default: string; /** Rows with this value come from their own file: they are replaced only by that file, never by the unit's workbook. */ apart?: { header: string; value: string } }
export function unitMergeOf(settings: Record<string, unknown> | undefined): UnitMerge | null {
  const u = settings?.unitMerge as Partial<UnitMerge> | undefined;
  return u && typeof u.header === "string" && typeof u.default === "string" ? (u as UnitMerge) : null;
}
/** What a unit upload did: the units the file brought and the units kept from the version before. */
export interface UnitMergeInfo { units: string[]; kept: string[]; rows: number; previousRows: number }
const unitOf = (cells: Record<string, RawCell>, um: UnitMerge) => { const v = cells[um.header]; return typeof v === "string" && v.trim() ? v.trim() : um.default; };
/** What a file replaces: a unit, or a unit's apart rows. */
const partOf = (cells: Record<string, RawCell>, um: UnitMerge) => (um.apart && cells[um.apart.header] === um.apart.value ? `${unitOf(cells, um)} · ${um.apart.value.toLowerCase()}` : unitOf(cells, um));
export function mergeByUnit(current: RawRow[], incoming: RawRow[], um: UnitMerge): { rows: RawRow[]; info: UnitMergeInfo } {
  const units = [...new Set(incoming.map((r) => partOf(r.cells, um)))];
  const kept = current.filter((r) => !units.includes(partOf(r.cells, um))).map((r) => ({ ...r, cells: { ...r.cells, [um.header]: unitOf(r.cells, um) } }));
  const keptUnits = [...new Set(kept.map((r) => partOf(r.cells, um)))];
  // Kept units first in the order they were stored, then the file's rows.
  const rows = [...kept, ...incoming].map((r, i) => ({ row: i + 2, cells: r.cells }));
  return { rows, info: { units, kept: keptUnits, rows: rows.length, previousRows: current.length } };
}
/** Secondary sheets merged the same way: rows tagged with a unit the file brings are replaced, the others kept. */
export function mergeAuxByUnit(previous: Record<string, AuxSheet> | null | undefined, next: Record<string, AuxSheet>, units: string[], um: UnitMerge): Record<string, AuxSheet> {
  const out: Record<string, AuxSheet> = { ...next };
  const part = (r: Record<string, unknown>) => { const u = typeof r.unit === "string" && r.unit ? r.unit : um.default; return typeof r.part === "string" ? `${u} · ${r.part.toLowerCase()}` : u; };
  for (const [id, prev] of Object.entries(previous ?? {})) {
    const keep = prev.rows.filter((r) => !units.includes(part(r))).map((r) => ({ ...r, unit: typeof r.unit === "string" && r.unit ? r.unit : um.default }));
    if (!keep.length) continue;
    const cur = out[id];
    const columns = cur?.columns ?? (prev.columns.some((c) => c.id === "unit") ? prev.columns : [{ id: "unit", label: "Unit", type: "string" as const }, ...prev.columns]);
    out[id] = { ...(cur ?? prev), columns, rows: [...keep, ...(cur?.rows ?? [])] };
  }
  return out;
}

async function currentRows(project: ProjectSummary): Promise<RawRow[]> {
  if (!project.currentUploadId) return [];
  const raw = await db().select().from(schema.uploadRows).where(eq(schema.uploadRows.uploadId, project.currentUploadId)).orderBy(schema.uploadRows.rowNo);
  return raw.map((r) => ({ row: r.rowNo, cells: r.cells }));
}

export async function addUpload(input: AddUploadInput): Promise<AddUploadResult> {
  const { project } = input;
  // Phase timings in the function log: when an upload is slow, they say which step it was.
  let mark = Date.now();
  const lap = (step: string) => { const now = Date.now(); console.log(`[upload ${project.id}] ${step}: ${now - mark} ms`); mark = now; };
  const workbook = await readWorkbook(input.buffer, input.fileName);
  lap("read workbook");
  let sheet = pickSheet(project.schemaMap, workbook);
  // Monthly projects: the file must be the log the template prepares; its months are merged into the rows already there.
  const cadence = cadenceOf(project.settings);
  let months: MonthMerge | undefined;
  if (cadence) {
    if (sheet.name !== project.schemaMap.sheet) throw new Error(`This file does not look like the ${project.schemaMap.sheet?.toLowerCase() ?? "data"} sheet (expected the same columns as the sheet the dashboard was built from).`);
    const merged = mergeByMonth(await currentRows(project), sheet.rows, cadence);
    months = merged.info;
    if (months.months.length === 0) throw new Error("No month could be read from the file: every row needs a month.");
    if (months.expected && !months.months.includes(months.expected) && !input.confirm) return { status: "confirm-month", months };
    sheet = { ...sheet, rows: merged.rows, totalRowsInSheet: merged.rows.length + 1 };
  }
  // Projects with business units: the file replaces its own units' rows only.
  const unitMerge = unitMergeOf(project.settings);
  let units: UnitMergeInfo | undefined;
  if (unitMerge) {
    if (sheet.name !== project.schemaMap.sheet) throw new Error(`This file does not look like the ${project.schemaMap.sheet?.toLowerCase() ?? "data"} sheet the dashboard reads.`);
    const merged = mergeByUnit(await currentRows(project), sheet.rows, unitMerge);
    units = merged.info;
    sheet = { ...sheet, rows: merged.rows, totalRowsInSheet: merged.rows.length + 1 };
    lap(`merge units (${merged.rows.length} rows)`);
  }
  const diff = diffSchema(project.schemaMap, sheet);
  const payload = describeDiff(diff, sheet);
  if (payload.needsConfirmation && !input.confirm) return { status: "needs-confirmation", diff: payload };

  const schemaMap = payload.needsConfirmation ? applyMapping(project.schemaMap, diff, sheet, input.mapping ?? {}) : project.schemaMap;
  const schemaChanged = JSON.stringify(schemaMap) !== JSON.stringify(project.schemaMap);
  const before = new Set(project.schemaMap.fields.map((f) => f.id));
  const addedFields = schemaMap.fields.filter((f) => !before.has(f.id));
  const layout = augmentLayoutForNewMeasures(project.layout, schemaMap, addedFields);
  const layoutChanged = layout !== project.layout;
  const last = await db().select({ v: schema.uploads.versionNo }).from(schema.uploads).where(eq(schema.uploads.projectId, project.id)).orderBy(desc(schema.uploads.versionNo)).limit(1);
  const versionNo = (last[0]?.v ?? 0) + 1;
  const uploadId = `upl_${nanoid(10)}`;
  const snapshot = { ...buildSnapshot(schemaMap, sheet, { uploadId, version: versionNo }), schemaHash: schemaHash(schemaMap) };
  lap("build snapshot");
  const stored = input.stored ?? await storeFile(input.buffer, project.id, uploadId, input.fileName);
  lap("store file");
  await db().insert(schema.uploads).values({
    id: uploadId, projectId: project.id, versionNo, fileName: input.fileName, fileSize: input.buffer.length, fileSha256: sha256(input.buffer),
    storageKind: stored.kind, storageRef: stored.ref, fileBytes: stored.bytes, uploadedBy: input.uploadedBy, sheetName: sheet.name,
    rowCount: snapshot.n, excludedCount: snapshot.excluded.length, headers: sheet.headers, schemaSnapshot: schemaMap, snapshot, status: "ready",
    sheets: await (async () => {
      const next = auxSheetsFor(typeof project.settings.template === "string" ? project.settings.template : undefined, workbook, schemaMap);
      if (!unitMerge || !units || !project.currentUploadId) return next;
      const prev = await db().select({ sheets: schema.uploads.sheets }).from(schema.uploads).where(eq(schema.uploads.id, project.currentUploadId)).limit(1);
      return mergeAuxByUnit(prev[0]?.sheets as Record<string, AuxSheet> | null, next, units.units, unitMerge);
    })(),
  });
  lap("insert upload");
  const rows = sheet.rows.map((r) => ({ uploadId, rowNo: r.row, cells: r.cells }));
  // Batches of 500 rows, four at a time.
  const batches: (typeof rows)[] = [];
  for (let i = 0; i < rows.length; i += 500) batches.push(rows.slice(i, i + 500));
  for (let i = 0; i < batches.length; i += 4) await Promise.all(batches.slice(i, i + 4).map((b) => db().insert(schema.uploadRows).values(b)));
  lap(`insert ${rows.length} rows`);
  await db().update(schema.projects).set({ currentUploadId: uploadId, updatedAt: new Date(), ...(schemaChanged ? { schemaMap } : {}), ...(layoutChanged ? { layout } : {}) }).where(eq(schema.projects.id, project.id));
  return { status: "created", uploadId, versionNo, rows: snapshot.n, excluded: snapshot.excluded.length, schemaChanged, diff: payload, ...(months ? { months } : {}), ...(units ? { units } : {}) };
}

/** Roll back (or forward) to a stored version. */
export async function activateUpload(projectId: string, uploadId: string) {
  const rows = await db().select().from(schema.uploads).where(and(eq(schema.uploads.id, uploadId), eq(schema.uploads.projectId, projectId))).limit(1);
  const u = rows[0];
  if (!u) return null;
  await db().update(schema.projects).set({ currentUploadId: u.id, updatedAt: new Date() }).where(eq(schema.projects.id, projectId));
  const project = await getProjectById(projectId);
  if (project) {
    const stored = u.snapshot as ({ schemaHash?: string } | null);
    if (!stored || stored.schemaHash !== schemaHash(project.schemaMap)) await rebuildSnapshot(u, project.schemaMap);
  }
  return toUploadSummary(u);
}

export async function getUploadFile(projectId: string, uploadId: string): Promise<{ fileName: string; bytes: Buffer | null; url: string | null; kind: string } | null> {
  const rows = await db().select().from(schema.uploads).where(and(eq(schema.uploads.id, uploadId), eq(schema.uploads.projectId, projectId))).limit(1);
  const u = rows[0];
  if (!u) return null;
  return { fileName: u.fileName, bytes: u.fileBytes ?? null, url: u.storageRef, kind: u.storageKind };
}

/** Deletes a stored version. If it was live, the newest remaining version becomes live. */
export async function deleteUpload(projectId: string, uploadId: string): Promise<{ ok: boolean; reason?: string; currentUploadId: string | null }> {
  const all = await db().select({ id: schema.uploads.id, versionNo: schema.uploads.versionNo }).from(schema.uploads).where(eq(schema.uploads.projectId, projectId)).orderBy(desc(schema.uploads.versionNo));
  if (!all.some((u) => u.id === uploadId)) return { ok: false, reason: "Version not found", currentUploadId: null };
  if (all.length === 1) return { ok: false, reason: "This is the only version. Delete the project instead.", currentUploadId: uploadId };
  const project = await getProjectById(projectId);
  await db().delete(schema.uploads).where(and(eq(schema.uploads.id, uploadId), eq(schema.uploads.projectId, projectId)));
  let current = project?.currentUploadId ?? null;
  if (current === uploadId) {
    const next = all.find((u) => u.id !== uploadId)!;
    await db().update(schema.projects).set({ currentUploadId: next.id, updatedAt: new Date() }).where(eq(schema.projects.id, projectId));
    current = next.id;
  }
  return { ok: true, currentUploadId: current };
}
