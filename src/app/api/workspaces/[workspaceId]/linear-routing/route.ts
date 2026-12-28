import { NextResponse } from "next/server";

import { readJsonBody } from "@/lib/http/json-body";
import { linearStatusMappingsUpdateSchema } from "@/lib/linear-routing/contracts";
import { saveLinearStatusMappings } from "@/lib/linear-routing/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RouteContext = {
  params: Promise<{ workspaceId: string }>;
};

/**
 * Saves the workspace's Linear status mappings. Stage routing (rework and
 * landing targets) is per factory: `/factories/[factoryId]/linear-stage-routing`.
 */
export async function PUT(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const parsed = await readJsonBody(
    request,
    linearStatusMappingsUpdateSchema,
    "Invalid Linear status mappings.",
  );
  if (!parsed.ok) return parsed.response;

  try {
    const statusMappings = await saveLinearStatusMappings({
      actorUserId: access.context.user.id,
      admin: createSupabaseAdminClient(),
      statusMappings: parsed.data.statusMappings,
      workspaceId: access.context.workspace.id,
    });
    return NextResponse.json({ statusMappings }, { status: 200 });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (code === "42501") {
      return NextResponse.json(
        { error: "Active workspace manager access is required." },
        { status: 403 },
      );
    }
    throw error;
  }
}
