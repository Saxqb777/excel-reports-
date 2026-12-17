import type { NextRequest } from "next/server";
import { getProjectById } from "@/lib/data/projects";
import { unlockView } from "@/lib/share/auth";

export const dynamic = "force-dynamic";

/** Enters the view password; a success sets the cookie that opens the dashboard on this browser. */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/projects/[id]/view-unlock">) {
  const { id } = await ctx.params;
  const project = await getProjectById(id);
  if (!project) return Response.json({ error: "Project not found" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { password?: string };
  return unlockView(project.id, body.password);
}
