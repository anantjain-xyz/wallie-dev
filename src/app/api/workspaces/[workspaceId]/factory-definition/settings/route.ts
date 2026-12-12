import {
  factoryDefinitionRouteParamsSchema,
  type FactoryDefinitionRouteContext,
} from "@/lib/factory-definitions/route-params";
import { loadFactorySettings, mutateFactorySettings } from "@/lib/factory-definitions/settings";
import { factorySettingsCommandSchema } from "@/lib/factory-definitions/settings-contracts";
import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/serialization";
import { selectFactory } from "@/lib/factory-definitions/storage";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const headers = { "Cache-Control": "private, no-store" };

function respond(body: unknown, status = 200) {
  return Response.json(body, { status, headers });
}

/**
 * Without a factory id this reads the workspace default factory (Workspace →
 * Integrations). The per-factory route re-exports it with `factoryId`, for the
 * Factory → Policies page. Both read through the viewer's RLS session, so a
 * factory the viewer cannot access, an archived factory, or a factory in another
 * workspace reads as unavailable. Only workspace owners and admins — the people
 * who may save a draft — see the unpublished draft.
 */
export async function GET(_request: Request, { params }: FactoryDefinitionRouteContext) {
  const parsed = factoryDefinitionRouteParamsSchema.safeParse(await params);
  if (!parsed.success) return respond({ error: "Invalid workspace id." }, 400);

  try {
    const access = await requireWorkspaceAccessById(parsed.data.workspaceId);
    if (!access.ok) return respond({ error: access.error }, access.status);
    const { currentMember, supabase, workspace } = access.context;
    const includeDraft = currentMember.role === "owner" || currentMember.role === "admin";
    const { factoryId } = parsed.data;
    if (factoryId) {
      const { data: factory, error } = await selectFactory(supabase, workspace.id, factoryId);
      if (error) throw error;
      if (!factory) return respond({ error: "Selected factory unavailable." }, 404);
    }
    const snapshot = factoryId
      ? await loadFactorySettings(supabase, workspace.id, includeDraft, factoryId)
      : await loadFactorySettings(supabase, workspace.id, includeDraft);
    return respond({ snapshot });
  } catch {
    return respond({ error: "Could not load the factory configuration." }, 500);
  }
}

export async function POST(request: Request, { params }: FactoryDefinitionRouteContext) {
  const parsed = factoryDefinitionRouteParamsSchema.safeParse(await params);
  if (!parsed.success) return respond({ error: "Invalid workspace id." }, 400);

  try {
    const access = await requireWorkspaceAccessById(parsed.data.workspaceId, {
      requireManager: true,
    });
    if (!access.ok) return respond({ error: access.error }, access.status);
    const body = parseFactoryDefinitionJson(await request.text().catch(() => ""));
    if (!body.ok) return respond({ error: body.message }, 400);
    const command = factorySettingsCommandSchema.safeParse(body.value);
    if (!command.success) {
      return respond(
        { error: command.error.issues[0]?.message ?? "Invalid factory configuration command." },
        400,
      );
    }

    const result = await mutateFactorySettings({
      client: createSupabaseAdminClient(),
      workspaceId: access.context.workspace.id,
      ...(parsed.data.factoryId ? { factoryId: parsed.data.factoryId } : {}),
      actorUserId: access.context.user.id,
      command: command.data,
    });
    return result.ok
      ? respond({ snapshot: result.snapshot })
      : respond({ error: result.error, diagnostics: result.diagnostics }, result.status);
  } catch {
    return respond({ error: "Could not update the factory configuration." }, 500);
  }
}
