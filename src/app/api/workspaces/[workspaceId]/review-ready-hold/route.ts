import { NextResponse } from "next/server";
import { z } from "zod";

import {
  defaultReviewReadyHoldSetting,
  mapReviewReadyHoldSetting,
  reviewReadyHoldUpdateSchema,
} from "@/lib/delivery-policy/review-ready-hold";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ workspaceId: string }> };

const pipelineIdSchema = z.string().uuid();
const SETTING_COLUMNS =
  "pipeline_id, hold_until_review_ready, settle_timeout_seconds, auto_repair_ci, auto_repair_review_comments, revision, updated_at";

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
    return NextResponse.json({ error: "Could not load the review-ready hold." }, { status: 500 });
  }
  if (!pipeline) return NextResponse.json({ error: "Pipeline not found." }, { status: 404 });

  const { data: row, error } = await supabase
    .from("pipeline_review_ready_settings")
    .select(SETTING_COLUMNS)
    .eq("pipeline_id", pipelineId.data)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: "Could not load the review-ready hold." }, { status: 500 });
  }
  return NextResponse.json({
    setting: row ? mapReviewReadyHoldSetting(row) : defaultReviewReadyHoldSetting(pipelineId.data),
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
  const parsed = reviewReadyHoldUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid review-ready hold." },
      { status: 400 },
    );
  }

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
    if (error.code === "PT409") {
      return NextResponse.json(
        { error: "The review-ready hold changed. Reload it before saving again." },
        { status: 409 },
      );
    }
    if (error.code === "42501") {
      return NextResponse.json({ error: "Workspace admin access is required." }, { status: 403 });
    }
    if (error.code === "22023" || error.code === "23514") {
      return NextResponse.json({ error: "Invalid review-ready hold." }, { status: 400 });
    }
    return NextResponse.json({ error: "Could not save the review-ready hold." }, { status: 500 });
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
