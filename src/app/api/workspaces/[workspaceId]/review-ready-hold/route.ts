import { NextResponse } from "next/server";

import { resolvePipelineRequest } from "@/lib/delivery-policy/pipeline-request";
import {
  defaultReviewReadyHoldSetting,
  mapReviewReadyHoldSetting,
  reviewReadyHoldUpdateSchema,
} from "@/lib/delivery-policy/review-ready-hold";
import { readJsonBody } from "@/lib/http/json-body";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";
import { settingSaveErrorResponse } from "@/lib/workspaces/setting-save-error";

type RouteContext = { params: Promise<{ workspaceId: string }> };

const SETTING_COLUMNS =
  "pipeline_id, hold_until_review_ready, settle_timeout_seconds, auto_repair_ci, auto_repair_review_comments, revision, updated_at";

export async function GET(request: Request, context: RouteContext) {
  const scope = await resolvePipelineRequest(
    request,
    context.params,
    "Could not load the review-ready hold.",
  );
  if (!scope.ok) return scope.response;
  const { supabase, workspace, pipelineId } = scope;

  const { data: row, error } = await supabase
    .from("pipeline_review_ready_settings")
    .select(SETTING_COLUMNS)
    .eq("pipeline_id", pipelineId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: "Could not load the review-ready hold." }, { status: 500 });
  }
  return NextResponse.json({
    setting: row ? mapReviewReadyHoldSetting(row) : defaultReviewReadyHoldSetting(pipelineId),
  });
}

export async function PUT(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const parsed = await readJsonBody(
    request,
    reviewReadyHoldUpdateSchema,
    "Invalid review-ready hold.",
  );
  if (!parsed.ok) return parsed.response;

  const admin = createSupabaseAdminClient();
  const args = {
    p_workspace_id: access.context.workspace.id,
    p_pipeline_id: parsed.data.pipelineId,
    p_actor_user_id: access.context.user.id,
    p_expected_revision: parsed.data.expectedRevision,
    p_hold_until_review_ready: parsed.data.holdUntilReviewReady,
    p_settle_timeout_seconds: parsed.data.settleTimeoutSeconds,
  };
  // Every flag is saved under one revision check. A client that does not
  // send a repair flag keeps the saved one (the SQL clears it with the hold).
  const { error } =
    parsed.data.autoRepairCi === undefined
      ? await admin.rpc("save_pipeline_review_ready_hold", args)
      : parsed.data.autoRepairReviewComments === undefined
        ? await admin.rpc("save_pipeline_review_ready_settings", {
            ...args,
            p_auto_repair_ci: parsed.data.autoRepairCi,
          })
        : await admin.rpc("save_pipeline_review_ready_settings", {
            ...args,
            p_auto_repair_ci: parsed.data.autoRepairCi,
            p_auto_repair_review_comments: parsed.data.autoRepairReviewComments,
          });
  if (error) {
    return settingSaveErrorResponse(error.code, ["22023", "23514"], {
      stale: "The review-ready hold changed. Reload it before saving again.",
      invalid: "Invalid review-ready hold.",
      failed: "Could not save the review-ready hold.",
    });
  }

  const { data: row, error: readError } = await admin
    .from("pipeline_review_ready_settings")
    .select(SETTING_COLUMNS)
    .eq("pipeline_id", parsed.data.pipelineId)
    .eq("workspace_id", access.context.workspace.id)
    .maybeSingle();
  if (readError || !row) {
    return NextResponse.json({ error: "Could not save the review-ready hold." }, { status: 500 });
  }
  return NextResponse.json({ setting: mapReviewReadyHoldSetting(row) });
}
