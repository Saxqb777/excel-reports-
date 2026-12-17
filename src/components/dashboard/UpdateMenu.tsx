"use client";
import { useEffect, useRef, useState } from "react";
import type { UploadTemplate } from "@/lib/dashboard/uploadTemplates";

/** Update data with the project's upload templates beside it: upload a file, or download the template filled with today's data. */
export function UpdateMenu({ projectId, templates, openPicker, busy, locked, label }: { projectId: string; templates: UploadTemplate[]; openPicker: () => void; busy: boolean; locked: boolean; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [open]);
  return (
    <div ref={ref} className="relative" data-keep-open>
      <button type="button" className="btn btn-accent h-7 whitespace-nowrap px-2 py-0 text-[14px]" onClick={() => setOpen((o) => !o)} disabled={busy} aria-haspopup="menu" aria-expanded={open}>
        {locked && <svg aria-hidden width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" className="mr-1 inline-block align-[-1px]"><rect x="3" y="7" width="10" height="7" rx="1" /><path d="M5 7V5a3 3 0 0 1 6 0v2" /></svg>}
        {busy ? "Loading…" : label}
        <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className="ml-1.5 inline-block align-[0px]" fill="currentColor"><path d="M1 3l4 4 4-4z" /></svg>
      </button>
      {open && (
        <div role="menu" className="v4-pop absolute right-0 top-[calc(100%+8px)] z-[50] w-72 rounded-[16px] border border-line bg-bg-elev p-1.5 shadow-[var(--shadow-pop)]">
          <button type="button" role="menuitem" className="flex w-full flex-col items-start rounded-[11px] px-3 py-2 text-left hover:bg-bg-hover" onClick={() => { setOpen(false); openPicker(); }}>
            <span className="text-[14.5px] font-semibold text-ink">Upload a file</span>
            <span className="text-[13px] text-ink-3">Choose the filled-in workbook from your computer</span>
          </button>
          {templates.map((t) => (
            <a key={t.id} role="menuitem" href={`/api/projects/${projectId}/template?t=${encodeURIComponent(t.id)}`} download className="flex w-full flex-col items-start rounded-[11px] px-3 py-2 text-left hover:bg-bg-hover" onClick={() => setTimeout(() => setOpen(false), 50)}>
              <span className="text-[14.5px] font-semibold text-ink">Download the {t.label}</span>
              <span className="text-[13px] text-ink-3">Excel file with today&apos;s data, ready to add to and upload</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
