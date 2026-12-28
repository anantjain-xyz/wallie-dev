import { z } from "zod";

import {
  projectionActionSchema,
  projectionHealthSchema,
} from "@/features/factory-overview/projection-health-contracts";
import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { privateError, privateJson } from "@/lib/http/private-json";

const commandSchema = z.strictObject({ action: projectionActionSchema });

export async function POST(
  request: Request,
  {
    params,
  }: {
    params: Promise<{ workspaceId: string; factoryId: string }>;
  },
) {
  if (new URL(request.url).search)
    return privateError("Unexpected query on a data update request.", 400);
  const raw = await readBoundedJsonBody(request, 1024);
  if (!raw.ok) {
    if (raw.code === "request_too_large") return privateError("The request is too large.", 413);
    if (raw.code === "unsupported_media_type")
      return privateError("Send the request as application/json.", 415);
    return privateError("Invalid data update request.", 400);
  }
  const command = commandSchema.safeParse(raw.body);
  if (!command.success) return privateError("Invalid data update request.", 400);

  const scope = await resolveFactoryRouteContext(params);
  if (!scope.ok) return scope.response;
  const { data, error } = await scope.access.supabase
    .rpc("control_factory_flow_projection", {
      p_workspace_id: scope.workspaceId,
      p_factory_id: scope.factoryId,
      p_action: command.data.action,
    })
    .abortSignal(request.signal);
  if (error?.code === "PT404") return privateError("Data update controls are unavailable.", 404);
  if (error) return privateError("Couldn’t update analytics data.", 503);
  const result = projectionHealthSchema.safeParse(data);
  return result.success
    ? privateJson(result.data)
    : privateError("Couldn’t read the analytics data status.", 503);
}
