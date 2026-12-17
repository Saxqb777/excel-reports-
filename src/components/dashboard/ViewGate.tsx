"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

/** Sign-in screen of a project with a view password. Nothing of the dashboard is sent to the browser until it is passed. */
export function ViewGate({ projectId, name, monogram, primary }: { projectId: string; name: string; monogram?: string; primary: string }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const res = await fetch(`/api/projects/${projectId}/view-unlock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setError(json.error ?? "Could not sign in."); return; }
    router.refresh();
  };
  return (
    <main className="flex min-h-screen items-center justify-center bg-bg px-5">
      <form onSubmit={submit} className="w-full max-w-sm rounded-[22px] border border-line bg-bg-elev p-7 shadow-[var(--shadow-pop)]">
        <div className="mb-6 flex items-center gap-3">
          <span className="num flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] text-[15px] font-bold text-white" style={{ background: primary }}>{(monogram || name.slice(0, 2)).toUpperCase()}</span>
          <div className="min-w-0"><div className="truncate text-[17px] font-bold text-ink">{name}</div><div className="text-[13.5px] text-ink-3">Reports and analytics</div></div>
        </div>
        <label className="mb-1.5 block text-[14px] font-semibold text-ink-2" htmlFor="view-pw">Password</label>
        <input id="view-pw" autoFocus type="password" autoComplete="current-password" className="field h-11 w-full rounded-[12px] px-3 text-[15px]" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <div role="alert" className="mt-2 text-[14px] text-neg">{error}</div>}
        <button type="submit" className="btn btn-accent mt-5 h-11 w-full rounded-full text-[15px] font-semibold" style={{ background: primary, borderColor: primary }} disabled={busy || !password}>{busy ? "Checking…" : "Open dashboard"}</button>
        <p className="mt-4 text-[13.5px] leading-snug text-ink-3">This dashboard is private. This browser stays signed in for 30 days.</p>
      </form>
    </main>
  );
}
