import type { NextRequest } from "next/server";
import { getProjectById, getSnapshot } from "@/lib/data/projects";
import { buildBmbTemplate, fromInputAux } from "@/lib/templates/bmbTemplate";
import { uploadTemplatesOf } from "@/lib/dashboard/uploadTemplates";
import { viewGuard } from "@/lib/share/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** The upload template of a project, filled with the data on the dashboard now, so it is always the latest to add to. */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/projects/[id]/template">) {
  const { id } = await ctx.params;
  const project = await getProjectById(id);
  if (!project) return Response.json({ error: "Project not found" }, { status: 404 });
  { const denied = await viewGuard(project.id); if (denied) return denied; }
  const want = new URL(req.url).searchParams.get("t");
  const tpl = uploadTemplatesOf(project.settings).find((t) => !want || t.id === want);
  if (!tpl) return Response.json({ error: "This dashboard has no upload template" }, { status: 404 });
  const snapshot = await getSnapshot(project);
  const { bls, imports } = fromInputAux(snapshot?.aux?.bmb_input);
  const url = new URL(req.url);
  const buf = await buildBmbTemplate(bls, imports, { dashboardUrl: `${url.protocol}//${url.host}/`, updated: new Date() });
  const stamp = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Dubai" }).replace(/ /g, "-");
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${tpl.fileName} ${stamp}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
