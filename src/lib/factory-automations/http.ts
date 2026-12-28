import "server-only";

import type { z } from "zod";

import { factoryResponseHeaders } from "@/lib/factories/route-context";
import { readPrivateCommand } from "@/lib/http/private-command";

const maxAutomationRequestBytes = 16 * 1024;

export function automationResponse(body: unknown, status = 200) {
  return Response.json(body, { status, headers: factoryResponseHeaders });
}

export function automationError(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  switch (code) {
    case "42501":
      return automationResponse({ error: "Factory manager access is required." }, 403);
    case "P0002":
    case "PT404":
      return automationResponse({ error: "Automation not found." }, 404);
    case "23505":
    case "PT409":
      return automationResponse({ error: "Automation changed. Reload before retrying." }, 409);
    case "P0011":
      return automationResponse({ error: "This factory is archived." }, 409);
    case "22023":
    case "23514":
    case "PT422":
      return automationResponse(
        { error: "The automation definition or assignment is invalid." },
        422,
      );
    default:
      return automationResponse({ error: "Could not complete the automation request." }, 500);
  }
}

export function readAutomationCommand<Command, Input>(
  request: Request,
  schema: z.ZodType<Command, z.ZodTypeDef, Input>,
) {
  return readPrivateCommand(request, schema, maxAutomationRequestBytes, {
    tooLarge: "The automation request is too large.",
    notJson: "Send the automation command as JSON.",
    invalid: "Check the automation command fields and try again.",
  });
}
