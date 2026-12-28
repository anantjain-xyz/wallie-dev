import { NextResponse } from "next/server";

import {
  defaultMergeOnApprovalSetting,
  mapMergeOnApprovalSetting,
  mergeOnApprovalUpdateSchema,
} from "@/lib/delivery-policy/merge-on-approval";
import { resolvePipelineRequest } from "@/lib/delivery-policy/pipeline-request";
import { readJsonBody } from "@/lib/http/json-body";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";
import { settingSaveErrorResponse } from "@/lib/workspaces/setting-save-error";

type RouteContext = { params: Promise<{ workspaceId: string }> };

const SETTING_COLUMNS = "pipeline_id, merge_on_approval, revision, updated_at";

/**
 * Merge on approval: whether approving a pipeline's final stage squash-merges
 * the session's pull request. Reads and saves go through RLS; the save RPC
 * takes the actor from the signed-in session, never from the request body.
 */
export async function GET(request: Request, context: RouteContext) {
  const scope = await resolvePipelineRequest(
    request,
    context.params,
    "Could not load the merge setting.",
  );
  if (!scope.ok) return scope.response;
  const { supabase, workspace, pipelineId } = scope;

  const { data: row, error } = await supabase
    .from("pipeline_merge_on_approval_settings")
    .select(SETTING_COLUMNS)
    .eq("pipeline_id", pipelineId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: "Could not load the merge setting." }, { status: 500 });
  }
  return NextResponse.json({
    setting: row ? mapMergeOnApprovalSetting(row) : defaultMergeOnApprovalSetting(pipelineId),
  });
}

export async function PUT(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const parsed = await readJsonBody(request, mergeOnApprovalUpdateSchema, "Invalid merge setting.");
  if (!parsed.ok) return parsed.response;

  const { supabase, workspace } = access.context;
  const { error } = await supabase.rpc("save_pipeline_merge_on_approval", {
    p_workspace_id: workspace.id,
    p_pipeline_id: parsed.data.pipelineId,
    p_expected_revision: parsed.data.expectedRevision,
    p_merge_on_approval: parsed.data.mergeOnApproval,
  });
  if (error) {
    return settingSaveErrorResponse(error.code, ["22023"], {
      stale: "The merge setting changed. Reload it before saving again.",
      invalid: "Invalid merge setting.",
      failed: "Could not save the merge setting.",
    });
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
