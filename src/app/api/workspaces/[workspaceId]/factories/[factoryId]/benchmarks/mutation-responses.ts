import type { z } from "zod";

import { errorCode } from "@/lib/error-code";
import { factoryResponseHeaders as headers } from "@/lib/factories/route-context";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { readPrivateCommand } from "@/lib/http/private-command";

export function readBenchmarkCommand<T>(
  request: Request,
  schema: z.ZodType<T>,
  validationMessage: string,
  maxBodyBytes = 256 * 1024,
) {
  return readPrivateCommand(request, schema, maxBodyBytes, {
    tooLarge: "The benchmark request is too large.",
    notJson: "Send the benchmark request as JSON.",
    invalid: validationMessage,
  });
}

export function benchmarkMutationFailure(resource: "suite" | "task", error: unknown) {
  const code = errorCode(error);
  const messages: Record<string, string> = {
    "42501": "Only a factory manager can save benchmark revisions.",
    P0002: `The benchmark ${resource} is unavailable in this factory.`,
    P0011: "This factory is archived.",
    PT409: `The benchmark ${resource} changed. Reload the latest revision before saving.`,
    PT422: "A selected benchmark task revision is unavailable in this factory.",
    "22023": `Review the benchmark ${resource} details and selection before saving.`,
  };
  const message = code && Object.hasOwn(messages, code) ? messages[code] : undefined;
  return Response.json(
    { error: message ?? `Could not save the benchmark ${resource} revision.` },
    { status: factoryErrorStatus(code), headers },
  );
}
