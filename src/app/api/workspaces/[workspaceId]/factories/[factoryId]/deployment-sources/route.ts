import {
  factoryDeploymentMaxBodyBytes,
  factoryDeploymentSourceCommandSchema,
  factoryDeploymentSourceSchema,
} from "@/lib/factory-deployments/contracts";
import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { privateError, privateJson } from "@/lib/http/private-json";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type Context = { params: Promise<{ workspaceId: string; factoryId: string }> };

export async function POST(request: Request, { params }: Context) {
  const context = await resolveFactoryRouteContext(params);
  if (!context.ok) return context.response;
  if (new URL(request.url).search) return privateError("Unexpected deployment source query.", 400);

  const raw = await readBoundedJsonBody(request, factoryDeploymentMaxBodyBytes);
  if (!raw.ok) {
    if (raw.code === "request_too_large")
      return privateError("The JSON request exceeds the supported size.", 413);
    if (raw.code === "unsupported_media_type")
      return privateError("Send the request as application/json.", 415);
    return privateError("Invalid deployment source command.", 400);
  }

  const command = factoryDeploymentSourceCommandSchema.safeParse(raw.body);
  if (!command.success) return privateError("Invalid deployment source command.", 400);
  const actor = {
    p_workspace_id: context.workspaceId,
    p_factory_id: context.factoryId,
    p_actor_user_id: context.access.user.id,
  };
  const admin = createSupabaseAdminClient();
  const input = command.data;
  const { data, error } =
    input.action === "approve"
      ? await admin.rpc("approve_factory_deployment_source", {
          ...actor,
          p_execution_grant_id: input.executionGrantId,
          p_execution_grant_version: input.executionGrantVersion,
          p_provider: input.provider,
          p_provider_project_id: input.providerProjectId,
          p_environment: input.environment,
          p_provider_time_authoritative: input.providerTimeAuthoritative,
        })
      : await admin.rpc("revoke_factory_deployment_source", {
          ...actor,
          p_source_id: input.sourceId,
        });
  if (error) {
    return privateError(
      "Could not change the deployment source.",
      error.code === "PT403" ? 403 : factoryErrorStatus(error.code),
    );
  }
  const source = factoryDeploymentSourceSchema.safeParse(data);
  if (!source.success) return privateError("Could not read the deployment source.", 500);
  return privateJson({ source: source.data }, input.action === "approve" ? 201 : 200);
}
