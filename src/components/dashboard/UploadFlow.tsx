"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { upload as uploadToBlob } from "@vercel/blob/client";
import type { DiffPayload, MonthMerge } from "@/lib/data/uploads";
import { Modal } from "./Modal";
import { guardedFetch, requestUnlock } from "./UnlockPrompt";
import { monthWord } from "@/lib/dashboard/cadence";

export { Modal };

export interface UploadOutcome { uploadId: string; versionNo: number; rows: number; excluded: number; schemaChanged: boolean; months?: MonthMerge }

/** A function request carries at most 4.5 MB on Vercel; larger workbooks go from the browser straight to Blob storage. */
const DIRECT_LIMIT = 4 * 1024 * 1024;

interface Props {
  projectId: string; onDone: (outcome: UploadOutcome) => void;
  /** The project has an update password and this browser has not entered it yet. */
  locked?: boolean;
  /** A monthly project: the month the dashboard expects next ("October"), for the drop overlay and the toast. */
  nextMonth?: string | null;
  /** "Update" while the offered month is the current one, else "Add". */
  monthAction?: "Update" | "Add";
  children: (api: { openPicker: () => void; busy: boolean }) => React.ReactNode;
}

/** Drag-anywhere upload with schema-change confirmation. Wraps the dashboard so the drop zone is the whole page. */
export function UploadFlow({ projectId, onDone, locked, nextMonth, monthAction = "Add", children }: Props) {
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ file: File; diff: DiffPayload } | null>(null);
  const [monthAsk, setMonthAsk] = useState<{ file: File; months: MonthMerge } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  // A large file is put into Blob once; confirming a column change re-sends the same reference.
  const blobs = useRef(new Map<File, string>());
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 5000); return () => clearTimeout(t); }, [toast]);

  const send = useCallback(async (file: File, confirm: boolean, map?: Record<string, string>) => {
    setBusy(true); setError(null);
    const fd = new FormData();
    if (file.size > DIRECT_LIMIT) {
      let ref = blobs.current.get(file);
      if (!ref) {
        try {
          const res = await uploadToBlob(`incoming/${projectId}/${file.name.replace(/[^\w.\-]+/g, "_")}`, file, { access: "private", handleUploadUrl: `/api/projects/${projectId}/uploads/blob`, multipart: file.size > 8 * 1024 * 1024 });
          ref = res.pathname;
          blobs.current.set(file, ref);
        } catch (e) {
          setBusy(false);
          setError(e instanceof Error ? e.message.replace(/^Vercel Blob: /, "") : "Upload failed");
          return;
        }
      }
      fd.set("blob", ref);
      fd.set("fileName", file.name);
    } else fd.set("file", file);
    if (confirm) fd.set("confirm", "1");
    if (map) fd.set("mapping", JSON.stringify(map));
    const res = await guardedFetch(projectId, `/api/projects/${projectId}/uploads`, { method: "POST", body: fd });
    const json = await res.json();
    setBusy(false);
    if (res.status === 409 && json.status === "confirm-month") { setMonthAsk({ file, months: json.months }); return; }
    if (res.status === 409) { setPending({ file, diff: json.diff }); setMapping(Object.fromEntries((json.diff as DiffPayload).added.map((a) => [a.header, "new"]))); return; }
    if (!res.ok) { setError(json.error ?? "Upload failed"); return; }
    setPending(null); setMonthAsk(null);
    setToast(json.months ? monthToast(json.months as MonthMerge, json.versionNo) : json.units ? `${(json.units.units as string[]).join(" and ")} updated${(json.units.kept as string[]).length ? ` · ${(json.units.kept as string[]).join(" and ")} kept as it was` : ""} · version ${json.versionNo}` : `Version ${json.versionNo} loaded · ${json.rows} rows${json.schemaChanged ? " · schema updated" : ""}`);
    onDone(json as UploadOutcome);
  }, [projectId, onDone]);

  const start = useCallback((file: File) => {
    if (!/\.(xlsx|xlsm|xlsb|xls|csv)$/i.test(file.name)) { setError("Drop an Excel or CSV file."); return; }
    void (async () => {
      // A locked dashboard asks for the password before anything is sent (a large file would otherwise upload first).
      if (locked && !(await requestUnlock(projectId))) return;
      await send(file, false);
    })();
  }, [send, locked, projectId]);

  // When the project is locked and this browser has not unlocked it yet, ask for the password before the file picker opens.
  const openPicker = useCallback(() => { void (async () => { if (locked && !(await requestUnlock(projectId))) return; inputRef.current?.click(); })(); }, [locked, projectId]);

  useEffect(() => {
    const onEnter = (e: DragEvent) => { if (!e.dataTransfer?.types.includes("Files")) return; depth.current++; setDragging(true); };
    const onLeave = () => { depth.current = Math.max(0, depth.current - 1); if (depth.current === 0) setDragging(false); };
    const onOver = (e: DragEvent) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); };
    const onDrop = (e: DragEvent) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); depth.current = 0; setDragging(false); start(e.dataTransfer.files[0]); };
    window.addEventListener("dragenter", onEnter); window.addEventListener("dragleave", onLeave); window.addEventListener("dragover", onOver); window.addEventListener("drop", onDrop);
    return () => { window.removeEventListener("dragenter", onEnter); window.removeEventListener("dragleave", onLeave); window.removeEventListener("dragover", onOver); window.removeEventListener("drop", onDrop); };
  }, [start]);

  return (
    <>
      <input ref={inputRef} type="file" accept=".xlsx,.xlsm,.xlsb,.xls,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) start(f); e.target.value = ""; }} />
      {children({ openPicker, busy })}
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-[color-mix(in_oklab,var(--bg)_82%,transparent)]">
          <div className="border border-accent bg-bg px-8 py-6 text-center">
            <div className="label mb-1 text-accent">{nextMonth ? `${monthAction} ${nextMonth}` : "Update data"}</div>
            <div className="text-[15px] font-medium">{nextMonth ? `Drop the sheet with ${nextMonth}'s rows` : "Drop the new workbook to refresh every visual"}</div>
            <div className="mt-1 text-[14px] text-ink-3">{nextMonth ? (monthAction === "Update" ? `${nextMonth}'s rows are replaced by the file's; earlier months stay as they are.` : "Its months are added to the dashboard; a month already there is replaced by the file's rows.") : "The previous version stays in history. Columns are checked against the known schema first."}</div>
          </div>
        </div>
      )}
      {busy && (
        <div className="fixed inset-x-0 top-0 z-[70] h-[2px] overflow-hidden bg-line"><div className="h-full w-1/3 animate-[slide_1.1s_linear_infinite] bg-accent" /></div>
      )}
      {pending && (
        <Modal title="The columns changed" onClose={() => setPending(null)} wide>
          <SchemaDiffView diff={pending.diff} mapping={mapping} setMapping={setMapping} />
          <div className="mt-5 flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-3">Confirming records the decisions in the project&rsquo;s schema, so future uploads with the same headers load without asking.</span>
            <div className="flex shrink-0 gap-2">
              <button type="button" className="btn" onClick={() => setPending(null)}>Cancel</button>
              <button type="button" className="btn btn-accent" disabled={busy} onClick={() => void send(pending.file, true, mapping)}>{busy ? "Loading…" : "Confirm and load"}</button>
            </div>
          </div>
        </Modal>
      )}
      {monthAsk && (
        <Modal title={monthAsk.months.expected ? `This file has ${list(monthAsk.months.months)}, not ${monthWord(monthAsk.months.expected)}` : "Add these months?"} onClose={() => setMonthAsk(null)}>
          <div className="space-y-3 text-[14.5px] text-ink-2">
            <p>The dashboard was expecting <span className="font-semibold text-ink">{monthWord(monthAsk.months.expected) ?? "the next month"}</span>. The file you dropped has rows for <span className="text-ink">{list(monthAsk.months.months)}</span>.</p>
            {monthAsk.months.replaced.length > 0 && <p><span className="font-semibold text-ink">{list(monthAsk.months.replaced)}</span> {monthAsk.months.replaced.length === 1 ? "is" : "are"} already on the dashboard: {monthAsk.months.replaced.length === 1 ? "its" : "their"} rows will be <span className="text-ink">replaced</span> by this file&rsquo;s. The other months stay as they are.</p>}
            {monthAsk.months.added.length > 0 && <p><span className="font-semibold text-ink">{list(monthAsk.months.added)}</span> will be added.</p>}
            <p className="text-ink-3">Fine if this is a correction. If you meant to add {monthWord(monthAsk.months.expected) ?? "the next month"}, cancel and check the Month column in the sheet.</p>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setMonthAsk(null)}>Cancel</button>
            <button type="button" className="btn btn-accent" disabled={busy} onClick={() => void send(monthAsk.file, true)}>{busy ? "Loading…" : monthAsk.months.replaced.length ? "Replace and load" : "Add anyway"}</button>
          </div>
        </Modal>
      )}
      {error && (
        <div role="alert" className="fixed bottom-4 left-1/2 z-[80] -translate-x-1/2 border border-neg bg-bg px-4 py-2 text-[14.5px] text-ink shadow-[var(--shadow-pop)]">
          <span className="text-neg">Upload failed.</span> {error} <button type="button" className="ml-3 text-ink-3 hover:text-ink" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
      {toast && (
        <div role="status" className="fixed bottom-4 left-1/2 z-[80] -translate-x-1/2 border border-line bg-bg-elev px-4 py-2 text-[14.5px] text-ink shadow-[var(--shadow-pop)]">
          <span className="num text-pos">●</span> {toast}
        </div>
      )}
    </>
  );
}


const list = (xs: string[]) => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
/** "October added · 14 rows" or "September replaced · 13 rows" for the toast after a monthly upload. */
function monthToast(m: MonthMerge, version: number): string {
  const parts: string[] = [];
  if (m.added.length) parts.push(`${list(m.added.map((x) => monthWord(x) ?? x))} added`);
  if (m.replaced.length) parts.push(`${list(m.replaced.map((x) => monthWord(x) ?? x))} replaced`);
  return `${parts.join(" · ") || "Loaded"} · ${m.rows} rows on the dashboard · version ${version}`;
}

function SchemaDiffView({ diff, mapping, setMapping }: { diff: DiffPayload; mapping: Record<string, string>; setMapping: (m: Record<string, string>) => void }) {
  const renamed = diff.matched.filter((m) => m.how !== "exact");
  return (
    <div className="space-y-4 text-[14.5px]">
      <p className="text-ink-2">The new file has <span className="num text-ink">{diff.rows}</span> rows on sheet <span className="num text-ink">{diff.sheet}</span>. Review what changed before it replaces the dashboard data.</p>
      {renamed.length > 0 && (
        <section>
          <div className="label mb-1.5">Renamed columns · matched automatically</div>
          <ul className="divide-y divide-line border border-line">
            {renamed.map((m) => <li key={m.fieldId} className="flex items-center justify-between gap-3 px-3 py-1.5"><span className="text-ink">{m.label}</span><span className="num text-ink-3">now reads from “{m.header}” <span className="text-ink-4">· {m.how}</span></span></li>)}
          </ul>
        </section>
      )}
      {diff.missing.length > 0 && (
        <section>
          <div className="label mb-1.5 text-warn">Missing columns · visuals using these will show empty values</div>
          <ul className="divide-y divide-line border border-line">
            {diff.missing.map((m) => <li key={m.fieldId} className="flex items-center justify-between gap-3 px-3 py-1.5"><span className="text-ink">{m.label}</span><span className="num text-ink-3">was “{m.source}”</span></li>)}
          </ul>
        </section>
      )}
      {diff.added.length > 0 && (
        <section>
          <div className="label mb-1.5">New columns · choose what to do</div>
          <ul className="divide-y divide-line border border-line">
            {diff.added.map((a) => (
              <li key={a.header} className="grid grid-cols-[1fr_auto] items-center gap-3 px-3 py-1.5">
                <div className="min-w-0"><div className="text-ink">{a.header} <span className="num text-ink-4">· {a.suggestedType}</span></div><div className="num truncate text-ink-3">{a.samples.join(" · ") || "no values yet"}</div></div>
                <select className="field h-7 text-[14px]" value={mapping[a.header] ?? "new"} onChange={(e) => setMapping({ ...mapping, [a.header]: e.target.value })}>
                  <option value="new">Add as a new field</option>
                  <option value="ignore">Ignore this column</option>
                  {diff.missing.map((m) => <option key={m.fieldId} value={m.fieldId}>This is “{m.label}” renamed</option>)}
                </select>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
