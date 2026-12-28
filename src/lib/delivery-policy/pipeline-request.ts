import { z } from "zod";

import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const pipelineIdSchema = z.string().uuid();

/**
 * Resolve a delivery setting read: workspace access, the `pipelineId` query, and
 * a pipeline of that workspace, all through the caller's RLS client.
 */
export async function resolvePipelineRequest(
  request: Request,
  params: Promise<{ workspaceId: string }>,
  loadError: string,
) {
  const refuse = (error: string, status: number) =>
    ({ ok: false, response: Response.json({ error }, { status }) }) as const;
  const access = await requireWorkspaceAccessById((await params).workspaceId);
  if (!access.ok) return refuse(access.error, access.status);

  const pipelineId = pipelineIdSchema.safeParse(
    new URL(request.url).searchParams.get("pipelineId"),
  );
  if (!pipelineId.success) return refuse("A valid pipeline id is required.", 400);

  const { supabase, workspace } = access.context;
  const { data: pipeline, error } = await supabase
    .from("pipelines")
    .select("id")
    .eq("id", pipelineId.data)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (error) return refuse(loadError, 500);
  if (!pipeline) return refuse("Pipeline not found.", 404);
  return { ok: true, supabase, workspace, pipelineId: pipelineId.data } as const;
}
