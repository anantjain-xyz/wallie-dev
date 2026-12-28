import type { z } from "zod";

import { errorCode } from "@/lib/error-code";
import { factoryResponseHeaders as headers } from "@/lib/factories/route-context";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { readPrivateCommand } from "@/lib/http/private-command";

// A valid 20,000-character rubric can use up to 12 JSON bytes per escaped code point.
const maxBodyBytes = 256 * 1024;

export function readScorerCommand<T>(
  request: Request,
  schema: z.ZodType<T>,
  validationMessage: string,
) {
  return readPrivateCommand(request, schema, maxBodyBytes, {
    tooLarge: "The scorer request is too large.",
    notJson: "Send the scorer as JSON.",
    invalid: validationMessage,
  });
}

export function scorerWriteFailure(error: unknown) {
  const code = errorCode(error);
  const messages: Record<string, string> = {
    "42501": "You need permission to manage this factory to save scorer revisions.",
    P0002: "The scorer is unavailable in this factory.",
    P0011: "This factory is archived.",
    PT409: "The scorer changed. Reload the latest revision before saving.",
    "23505": "A scorer with this identifier already exists in this factory.",
    "22023": "Enter a rubric with valid evidence and scoring rules.",
  };
  const message = code && Object.hasOwn(messages, code) ? messages[code] : undefined;
  return Response.json(
    {
      error: message ?? "Could not save the scorer revision.",
      ...(code === "23505" ? { code: "identifier_in_use" } : {}),
      ...(code === "PT409" ? { code: "stale_revision" } : {}),
    },
    { status: factoryErrorStatus(code), headers },
  );
}
