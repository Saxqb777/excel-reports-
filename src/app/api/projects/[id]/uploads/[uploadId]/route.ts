import type { NextRequest } from "next/server";
import { getProjectById } from "@/lib/data/projects";
import { deleteUpload } from "@/lib/data/uploads";
import { hasUpdateAccess, lockedResponse, viewGuard } from "@/lib/share/auth";

export const dynamic = "force-dynamic";

export async function DELETE(_req: NextRequest, ctx: RouteContext<"/api/projects/[id]/uploads/[uploadId]">) {
  const { id, uploadId } = await ctx.params;
  const project = await getProjectById(id);
  if (!project) return Response.json({ error: "Project not found" }, { status: 404 });
  { const denied = await viewGuard(project.id); if (denied) return denied; }
  if (!(await hasUpdateAccess(project.id))) return lockedResponse();
  const res = await deleteUpload(project.id, uploadId);
  if (!res.ok) return Response.json({ error: res.reason }, { status: 400 });
  return Response.json(res);
}
