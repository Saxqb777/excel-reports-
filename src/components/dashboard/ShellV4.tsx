"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Theme } from "@/lib/dashboard/types";
import type { UploadSummary } from "@/lib/data/projects";
import { DISPLAY_TIME_ZONE, formatDateTime } from "@/lib/engine/format";
import { ThemeToggle } from "./ThemeToggle";
import { PageIcon } from "./ShellV2";
import { useDashboard } from "@/lib/ui/dashboard-state";

/** Pages that hold the workings rather than the story: listed apart in the sidebar. */
const DATA_PAGE = /reconcil|register|data quality|checks?$|tie/i;

function greeting(): string {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: DISPLAY_TIME_ZONE }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/**
 * The studio look (settings.ui = "v4"): a floating white sidebar with the report's pages and, apart, its data pages; a
 * header that greets the reader and names the page; pill-shaped filters; large rounded cards on a soft grey canvas;
 * monochrome charts with the headline card inverted. Dark mode inverts the canvas and keeps the same contrast.
 */
export function ShellV4({ theme, name, description, pages, activePage, onPage, upload, primary, actions, homeHref = "/projects", scope, filters, banner, children, footer }: {
  theme: Theme; name: string; description?: string | null; pages: { id: string; title: string; unit?: string }[]; activePage: string; onPage: (id: string) => void; upload: UploadSummary | null;
  primary?: ReactNode; actions?: ReactNode; homeHref?: string | null; scope?: string; filters?: ReactNode; banner?: ReactNode; children: ReactNode; footer?: ReactNode;
}) {
  const monogram = theme.monogram ?? name.split(/\s+/).map((s) => s[0]).join("").slice(0, 2).toUpperCase();
  const [more, setMore] = useState(false);
  const [menu, setMenu] = useState(false);
  const [hello, setHello] = useState<string | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setHello(greeting()); }, []);
  useEffect(() => {
    if (!more && !menu) return;
    const h = (e: MouseEvent) => {
      if (more && moreRef.current && !moreRef.current.contains(e.target as Node)) setMore(false);
      if (menu && menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false);
    };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { setMore(false); setMenu(false); } };
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [more, menu]);
  // Business-unit switch: the group, or one unit (its pages only, the page tinted in its colour).
  const { layout, state, dispatch } = useDashboard();
  const sw = layout.switcher;
  const sel = sw ? state.controls[sw.field]?.[0] ?? null : null;
  const visible = pages.filter((p) => !p.unit || !sel || p.unit === sel);
  useEffect(() => { if (!visible.some((p) => p.id === activePage) && visible[0]) onPage(visible[0].id); }, [visible, activePage, onPage]);
  const tint = sw ? (sel ? sw.options.find((o) => o.value === sel)?.color : sw.allColor) ?? sw.allColor : null;
  const choose = (value: string | null) => { if (sw) dispatch({ type: "control", field: sw.field, values: value ? [value] : [] }); };
  const switcher = sw ? (
    <div className="v4-switch inline-flex shrink-0 items-center gap-1 rounded-full p-1" role="tablist" aria-label={sw.label ?? "Business unit"}>
      {[{ value: null as string | null, label: sw.all, color: sw.allColor }, ...sw.options.map((o) => ({ value: o.value as string | null, label: o.value, color: o.color }))].map((o) => {
        const on = o.value === sel;
        return (
          <button key={o.label} type="button" role="tab" aria-selected={on} onClick={() => choose(o.value)}
            className={`v4-switch-opt flex h-8 items-center gap-2 whitespace-nowrap rounded-full px-3.5 text-[13.5px] font-semibold ${on ? "v4-switch-on" : ""}`} style={on ? { background: o.color, color: "#fff" } : undefined}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: on ? "#fff" : o.color }} />{o.label}
          </button>
        );
      })}
    </div>
  ) : null;
  const active = pages.find((p) => p.id === activePage);
  const story = visible.filter((p) => !DATA_PAGE.test(p.title) && !p.unit);
  const unitGroups = sw ? sw.options.map((o) => ({ unit: o.value, color: o.color, pages: visible.filter((p) => p.unit === o.value && !DATA_PAGE.test(p.title)) })).filter((g) => g.pages.length) : [];
  const loose = visible.filter((p) => p.unit && !DATA_PAGE.test(p.title) && !unitGroups.some((g) => g.unit === p.unit));
  const data = visible.filter((p) => DATA_PAGE.test(p.title));
  // A pick closes the menu, except inside an item that opens its own choices (Export: PNG or PDF), which stays open until done.
  const closeOnPick = (set: (b: boolean) => void) => (e: React.MouseEvent) => { const t = e.target as HTMLElement; if (t.closest("[data-keep-open]")) return; if (t.closest("button,a")) setTimeout(() => set(false), 50); };
  const mark = <span className="v4-mark num flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] text-[14px] font-bold">{theme.logoUrl ? <img src={theme.logoUrl} alt="" className="h-6 w-6 object-contain" /> : monogram}</span>;
  const navButton = (p: { id: string; title: string }) => {
    const on = p.id === activePage;
    return (
      <button key={p.id} type="button" onClick={() => onPage(p.id)} aria-current={on ? "page" : undefined}
        className={`v4-nav flex h-9 w-full shrink-0 items-center gap-3 rounded-[12px] px-3 text-left text-[14.5px] font-semibold ${on ? "v4-nav-on" : ""}`}>
        <PageIcon title={p.title} on={false} size={17} />
        <span className="min-w-0 truncate">{p.title}</span>
      </button>
    );
  };
  return (
    <div className="v4-canvas min-h-screen lg:flex lg:gap-4 lg:p-4" data-ui="v4" style={tint ? ({ "--accent": tint, "--accent-ink": "#ffffff", "--accent-wash": `color-mix(in oklab, ${tint} 12%, transparent)` } as React.CSSProperties) : undefined}>
      {/* Sidebar (laptop and up) */}
      <aside className="v4-side sticky top-4 z-[40] hidden h-[calc(100vh-2rem)] w-[236px] shrink-0 flex-col rounded-[28px] px-4 py-5 lg:flex" aria-label="Pages">
        {homeHref ? <Link href={homeHref} className="flex items-center gap-3 px-1" title="Reports and analytics">{mark}<span className="truncate-2 text-[15.5px] font-bold leading-tight text-ink">{name}</span></Link>
          : <div className="flex items-center gap-3 px-1">{mark}<span className="truncate-2 text-[15.5px] font-bold leading-tight text-ink">{name}</span></div>}
        <div className="-mx-1 mt-5 min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-width:thin]">
        <nav className="flex flex-col gap-0.5" aria-label="Report pages">{story.map(navButton)}{loose.map(navButton)}</nav>
        {unitGroups.map((g) => (
          <div key={g.unit}>
            <div className="mt-4 flex items-center gap-2 px-3 pb-1 text-[11.5px] font-bold uppercase tracking-[0.08em] text-ink-4"><span className="h-2 w-2 rounded-full" style={{ background: g.color }} />{g.unit}</div>
            <nav className="flex flex-col gap-0.5" aria-label={`${g.unit} pages`}>{g.pages.map(navButton)}</nav>
          </div>
        ))}
        {data.length > 0 && (
          <>
            <div className="mt-4 px-3 pb-1 text-[11.5px] font-bold uppercase tracking-[0.08em] text-ink-4">Data</div>
            <nav className="flex flex-col gap-0.5" aria-label="Data pages">{data.map(navButton)}</nav>
          </>
        )}
        </div>
        <div className="shrink-0 space-y-3 px-1 pt-3">
          {upload && <div className="num text-[12.5px] leading-snug text-ink-3">Version {upload.versionNo}<br />Updated {formatDateTime(upload.uploadedAt)}</div>}
          <ThemeToggle defaultMode={theme.mode} scope={scope} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phone and tablet: compact bar + page chips */}
        <header className="v4-topbar sticky top-0 z-[30] lg:hidden">
          <div className="flex items-center gap-3 px-3 py-2.5">
            {mark}
            <span className="min-w-0 flex-1 truncate text-[15.5px] font-bold text-ink">{name}</span>
            {primary}
            <div ref={menuRef} className="relative">
              <button type="button" className="v4-round flex h-9 w-9 items-center justify-center rounded-full" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-haspopup="menu" aria-label="Menu">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="currentColor"><circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" /></svg>
              </button>
              {menu && (
                <div role="menu" className="v4-pop absolute right-0 top-11 z-[45] flex w-64 flex-col gap-2 rounded-[18px] p-3 [&_a]:w-full [&_button]:w-full [&_button]:justify-start" onClick={closeOnPick(setMenu)}>
                  {upload && <div className="num text-[13.5px] leading-tight text-ink-3">Version {upload.versionNo} · {formatDateTime(upload.uploadedAt)}</div>}
                  {actions}
                  <ThemeToggle defaultMode={theme.mode} scope={scope} />
                </div>
              )}
            </div>
          </div>
          {switcher && <div className="overflow-x-auto px-3 pb-2">{switcher}</div>}
          <nav className="flex items-stretch gap-1.5 overflow-x-auto px-3 pb-2.5" aria-label="Dashboard pages">
            {visible.map((p) => <button key={p.id} type="button" onClick={() => onPage(p.id)} className={`v4-chip shrink-0 rounded-full px-3.5 py-1.5 text-[13.5px] font-semibold ${p.id === activePage ? "v4-chip-on" : ""}`} aria-current={p.id === activePage ? "page" : undefined}>{p.title}</button>)}
          </nav>
        </header>

        {/* Laptop: greeting, page title, actions */}
        <header className="hidden items-end justify-between gap-6 px-2 pt-2 pb-3 lg:flex">
          <div className="min-w-0">
            <div className="text-[14px] font-semibold text-ink-3" suppressHydrationWarning>{hello ?? " "}</div>
            <h1 className="truncate text-[30px] font-bold leading-tight tracking-[-0.02em] text-ink">{active?.title ?? name}</h1>
          </div>
          {switcher && <div className="hidden min-w-0 flex-1 justify-center xl:flex">{switcher}</div>}
          <div className="flex shrink-0 items-center gap-2.5">
            {primary}
            {actions && (
              <div ref={moreRef} className="relative">
                <button type="button" className="v4-round flex h-10 w-10 items-center justify-center rounded-full" onClick={() => setMore((m) => !m)} aria-expanded={more} aria-haspopup="menu" aria-label="More actions" title="More actions">
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="currentColor"><circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" /></svg>
                </button>
                {more && (
                  <div role="menu" className="v4-pop absolute right-0 top-12 z-[45] flex w-60 flex-col gap-1.5 rounded-[18px] p-2 [&_a]:w-full [&_button]:w-full [&_button]:justify-start" onClick={closeOnPick(setMore)}>
                    {actions}
                  </div>
                )}
              </div>
            )}
          </div>
        </header>
        {switcher && <div className="hidden px-2 pb-2 lg:block xl:hidden">{switcher}</div>}
        {filters && <div className="v4-filters px-3 pb-1 lg:px-2">{filters}</div>}
        {banner && <div className="v4-banner px-3 pt-1 lg:px-2">{banner}</div>}
        <main className="flex-1">{children}</main>
        {description && <div className="px-3 pb-1 text-[13px] text-ink-3 lg:px-2">{description}</div>}
        {footer && <div className="v4-footer px-1">{footer}</div>}
      </div>
    </div>
  );
}
