import { retentionChangedCode, runRetentionSaveSchema } from "@/lib/run-exports/contracts";
import {
  factoryResponseHeaders as headers,
  resolveFactoryRouteContext,
} from "@/lib/factories/route-context";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type RouteContext = { params: Promise<{ workspaceId: string; factoryId: string }> };

// Retention deletes run content, so reading and saving it stays limited to
// workspace owners and admins, as it was when limits were workspace-wide.
const managerOnly = { requireManager: true } as const;

export async function GET(_request: Request, { params }: RouteContext) {
  const context = await resolveFactoryRouteContext(params, managerOnly);
  if (!context.ok) return context.response;

  const { data, error } = await context.access.supabase
    .from("factory_run_retention")
    .select("transcript_days, evidence_days, context_days")
    .eq("workspace_id", context.workspaceId)
    .eq("factory_id", context.factoryId)
    .maybeSingle();
  if (error) {
    return Response.json({ error: "Could not load run retention." }, { status: 500, headers });
  }
  // A factory without a saved row keeps everything indefinitely.
  return Response.json(
    {
      retention: {
        transcriptDays: data?.transcript_days ?? null,
        evidenceDays: data?.evidence_days ?? null,
        contextDays: data?.context_days ?? null,
      },
    },
    { headers },
  );
}

export async function PUT(request: Request, { params }: RouteContext) {
  const context = await resolveFactoryRouteContext(params, managerOnly);
  if (!context.ok) return context.response;

  const update = runRetentionSaveSchema.safeParse(await request.json().catch(() => null));
  if (!update.success) {
    return Response.json(
      { error: "Reload and review the retention limits before saving." },
      { status: 400, headers },
    );
  }

  const { expected, retention, confirmShortening } = update.data;
  const { data, error } = await createSupabaseAdminClient().rpc("save_factory_run_retention", {
    p_workspace_id: context.workspaceId,
    p_factory_id: context.factoryId,
    p_actor_user_id: context.access.user.id,
    p_expected_limits: expected,
    p_confirm_shortening: confirmShortening,
    p_transcript_days: retention.transcriptDays ?? undefined,
    p_evidence_days: retention.evidenceDays ?? undefined,
    p_context_days: retention.contextDays ?? undefined,
  });
  if (error?.code === "PT409") {
    return Response.json(
      {
        code: retentionChangedCode,
        error: "Retention limits changed. Reload the saved limits and review before saving.",
      },
      { status: 409, headers },
    );
  }
  if (error?.code === "PT422") {
    return Response.json(
      { error: "Review and confirm the shorter retention limits before saving." },
      { status: 422, headers },
    );
  }
  if (error?.code === "42501") {
    return Response.json(
      { error: "Workspace admin access is required." },
      { status: 403, headers },
    );
  }
  if (error?.code === "P0002") {
    return Response.json(
      { error: "Choose an active factory to change its retention limits." },
      { status: 404, headers },
    );
  }
  if (error || !data) {
    return Response.json({ error: "Could not save run retention." }, { status: 500, headers });
  }

  return Response.json(
    {
      retention: {
        transcriptDays: data.transcript_days,
        evidenceDays: data.evidence_days,
        contextDays: data.context_days,
      },
    },
    { headers },
  );
}
