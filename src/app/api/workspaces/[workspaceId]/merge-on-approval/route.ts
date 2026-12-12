import { NextResponse } from "next/server";
import { z } from "zod";

import {
  defaultMergeOnApprovalSetting,
  mapMergeOnApprovalSetting,
  mergeOnApprovalUpdateSchema,
} from "@/lib/delivery-policy/merge-on-approval";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ workspaceId: string }> };

const pipelineIdSchema = z.string().uuid();
const SETTING_COLUMNS = "pipeline_id, merge_on_approval, revision, updated_at";

/**
 * Merge on approval: whether approving a pipeline's final stage squash-merges
 * the session's pull request. Reads and saves go through RLS; the save RPC
 * takes the actor from the signed-in session, never from the request body.
 */
export async function GET(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const pipelineId = pipelineIdSchema.safeParse(
    new URL(request.url).searchParams.get("pipelineId"),
  );
  if (!pipelineId.success) {
    return NextResponse.json({ error: "A valid pipeline id is required." }, { status: 400 });
  }

  const { supabase, workspace } = access.context;
  const { data: pipeline, error: pipelineError } = await supabase
    .from("pipelines")
    .select("id")
    .eq("id", pipelineId.data)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (pipelineError) {
    return NextResponse.json({ error: "Could not load the merge setting." }, { status: 500 });
  }
  if (!pipeline) return NextResponse.json({ error: "Pipeline not found." }, { status: 404 });

  const { data: row, error } = await supabase
    .from("pipeline_merge_on_approval_settings")
    .select(SETTING_COLUMNS)
    .eq("pipeline_id", pipelineId.data)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: "Could not load the merge setting." }, { status: 500 });
  }
  return NextResponse.json({
    setting: row ? mapMergeOnApprovalSetting(row) : defaultMergeOnApprovalSetting(pipelineId.data),
  });
}

export async function PUT(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = mergeOnApprovalUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid merge setting." },
      { status: 400 },
    );
  }

  const { supabase, workspace } = access.context;
  const { error } = await supabase.rpc("save_pipeline_merge_on_approval", {
    p_workspace_id: workspace.id,
    p_pipeline_id: parsed.data.pipelineId,
    p_expected_revision: parsed.data.expectedRevision,
    p_merge_on_approval: parsed.data.mergeOnApproval,
  });
  if (error) {
    if (error.code === "PT409") {
      return NextResponse.json(
        { error: "The merge setting changed. Reload it before saving again." },
        { status: 409 },
      );
    }
    if (error.code === "42501") {
      return NextResponse.json({ error: "Workspace admin access is required." }, { status: 403 });
    }
    if (error.code === "22023") {
      return NextResponse.json({ error: "Invalid merge setting." }, { status: 400 });
    }
    return NextResponse.json({ error: "Could not save the merge setting." }, { status: 500 });
  }

  const { data: row, error: readError } = await supabase
    .from("pipeline_merge_on_approval_settings")
    .select(SETTING_COLUMNS)
    .eq("pipeline_id", parsed.data.pipelineId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (readError || !row) {
    return NextResponse.json({ error: "Could not save the merge setting." }, { status: 500 });
  }
  return NextResponse.json({ setting: mapMergeOnApprovalSetting(row) });
}
