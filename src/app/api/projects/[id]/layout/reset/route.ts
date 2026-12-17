import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db/client";
import { getProjectById } from "@/lib/data/projects";
import { proposeLayout } from "@/lib/dashboard/propose";
import { agthiaLayout } from "@/lib/templates/agthia";
import { shipmentsLayout } from "@/lib/templates/shipments";
import { containersLayout } from "@/lib/templates/containers";
import { savingsLayout } from "@/lib/templates/savings";
import { exitCertLayout } from "@/lib/templates/exitcert";
import { freightLayout } from "@/lib/templates/freight";
import { srnLayout } from "@/lib/templates/srn";
import { viewGuard } from "@/lib/share/auth";

export const dynamic = "force-dynamic";

export async function POST(_req: NextRequest, ctx: RouteContext<"/api/projects/[id]/layout/reset">) {
  const { id } = await ctx.params;
  const project = await getProjectById(id);
  if (!project) return Response.json({ error: "Project not found" }, { status: 404 });
  { const denied = await viewGuard(project.id); if (denied) return denied; }
  const template = project.settings.template;
  const layout = template === "savings" ? savingsLayout() : template === "srn" ? srnLayout() : template === "exitcert" ? exitCertLayout(project.schemaMap) : template === "freight" ? freightLayout(project.schemaMap) : template === "agthia" ? agthiaLayout(project.schemaMap) : template === "shipments" ? shipmentsLayout(project.schemaMap) : template === "containers" ? containersLayout(project.schemaMap) : proposeLayout(project.schemaMap);
  await db().update(schema.projects).set({ layout, updatedAt: new Date() }).where(eq(schema.projects.id, project.id));
  return Response.json({ layout });
}
