import "server-only";

import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/serialization";
import { factoryResponseHeaders } from "@/lib/factories/route-context";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { readBoundedJsonBytes } from "@/lib/http/bounded-json-body";

export function workflowAuthoringResponse(body: unknown, status = 200) {
  return Response.json(body, { status, headers: factoryResponseHeaders });
}

export async function readWorkflowAuthoringCommand(request: Request) {
  const body = await readBoundedJsonBytes(request, 264_192);
  if (!body.ok) return null;
  const result = parseFactoryDefinitionJson(new TextDecoder().decode(body.bytes));
  return result.ok ? result.value : null;
}

export function workflowAuthoringError(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const status =
    code === "PT422"
      ? 422
      : code === "PT404"
        ? 404
        : factoryErrorStatus(typeof code === "string" ? code : undefined);
  const message =
    status < 500 &&
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
      ? error.message
      : "Could not complete the workflow editor request.";
  return workflowAuthoringResponse({ error: message }, status);
}
