import {
  factoryDefinitionRouteParamsSchema,
  type FactoryDefinitionRouteContext,
} from "@/lib/factory-definitions/route-params";
import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/serialization";
import { selectFactory } from "@/lib/factory-definitions/storage";
import { privateError, privateJson } from "@/lib/http/private-json";
import {
  routingPreviewRequestSchema,
  routingPreviewResponseSchema,
} from "@/lib/model-routing/decision-contracts";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export async function POST(request: Request, { params }: FactoryDefinitionRouteContext) {
  const route = factoryDefinitionRouteParamsSchema.safeParse(await params);
  if (!route.success) return privateError("Invalid workspace or factory ID.", 400);

  try {
    const access = await requireWorkspaceAccessById(route.data.workspaceId, {
      requireManager: true,
    });
    if (!access.ok) return privateError(access.error, access.status);

    const body = parseFactoryDefinitionJson(await request.text().catch(() => ""));
    if (!body.ok) return privateError(body.message, 400);
    const preview = routingPreviewRequestSchema.safeParse(body.value);
    if (!preview.success)
      return privateError("Specify the saved draft and a task class slug.", 400);

    const { workspace, user, supabase } = access.context;
    const factory = await selectFactory(supabase, workspace.id, route.data.factoryId);
    if (factory.error) throw factory.error;
    if (!factory.data) return privateError("Factory is unavailable.", 404);

    const { data, error } = await createSupabaseAdminClient().rpc("preview_factory_model_routing", {
      p_workspace_id: workspace.id,
      p_factory_id: factory.data.id,
      p_actor_user_id: user.id,
      p_expected_activation_number: preview.data.expectedActivationNumber,
      p_draft_id: preview.data.draftId,
      p_task_class_slug: preview.data.taskClassSlug,
    });
    switch (error?.code) {
      case "PT409":
        return privateError(
          "The active definition or draft changed. Reload before previewing.",
          409,
        );
      case "42501":
        return privateError("Active factory manager access is required.", 403);
      case "P0002":
        return privateError("The saved draft is unavailable.", 404);
      default:
        break;
    }
    if (error) throw error;

    const result = routingPreviewResponseSchema.parse(data);
    if (result.draftId !== preview.data.draftId) {
      return privateError("The routing preview did not match the saved draft.", 409);
    }
    return privateJson(result);
  } catch {
    return privateError("Could not preview model routing.", 500);
  }
}
