import { NextResponse } from "next/server";

import { deliveryPolicyUpdateSchema, mapDeliveryPolicy } from "@/lib/delivery-policy/contracts";
import { resolvePipelineRequest } from "@/lib/delivery-policy/pipeline-request";
import { readJsonBody } from "@/lib/http/json-body";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";
import { settingSaveErrorResponse } from "@/lib/workspaces/setting-save-error";

type RouteContext = { params: Promise<{ workspaceId: string }> };

export async function GET(request: Request, context: RouteContext) {
  const scope = await resolvePipelineRequest(
    request,
    context.params,
    "Could not load the delivery policy.",
  );
  if (!scope.ok) return scope.response;
  const { supabase, workspace, pipelineId } = scope;

  const { data: current, error: currentError } = await supabase
    .from("delivery_policies")
    .select("current_revision_id")
    .eq("pipeline_id", pipelineId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (currentError) {
    return NextResponse.json({ error: "Could not load the delivery policy." }, { status: 500 });
  }
  if (!current) return NextResponse.json({ policy: null });

  const { data: revision, error: revisionError } = await supabase
    .from("delivery_policy_revisions")
    .select("*")
    .eq("id", current.current_revision_id)
    .eq("pipeline_id", pipelineId)
    .eq("workspace_id", workspace.id)
    .single();
  if (revisionError || !revision) {
    return NextResponse.json({ error: "Could not load the delivery policy." }, { status: 500 });
  }

  return NextResponse.json({ policy: mapDeliveryPolicy(revision) });
}

export async function PUT(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const parsed = await readJsonBody(
    request,
    deliveryPolicyUpdateSchema,
    "Invalid delivery policy.",
  );
  if (!parsed.ok) return parsed.response;

  const { data, error } = await createSupabaseAdminClient().rpc("save_delivery_policy", {
    p_workspace_id: access.context.workspace.id,
    p_pipeline_id: parsed.data.pipelineId,
    p_actor_user_id: access.context.user.id,
    p_expected_revision: parsed.data.expectedRevision,
    p_requirements: parsed.data.requirements,
  });
  if (error) {
    return settingSaveErrorResponse(error.code, ["22023", "23503", "23514", "P0002"], {
      stale: "The delivery policy changed. Reload it before saving again.",
      invalid: "Invalid pipeline or delivery policy.",
      failed: "Could not save the delivery policy.",
    });
  }
  if (!data) {
    return NextResponse.json({ error: "Could not save the delivery policy." }, { status: 500 });
  }

  return NextResponse.json({ policy: mapDeliveryPolicy(data) });
}
