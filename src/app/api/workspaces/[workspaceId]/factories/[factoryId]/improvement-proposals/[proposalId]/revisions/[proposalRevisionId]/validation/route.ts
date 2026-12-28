import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { isSameOriginFactoryOAuthPost } from "@/lib/factory-oauth/browser-auth";
import { factoryImprovementValidationCommandSchema } from "@/lib/factory-proposals/validation-contracts";
import {
  readFactoryImprovementValidation,
  startFactoryImprovementValidation,
} from "@/lib/factory-proposals/validation-server";
import { privateError, privateJson } from "@/lib/http/private-json";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { wakeWorker } from "@/lib/worker/wake";

import { readBenchmarkCommand } from "../../../../../benchmarks/mutation-responses";
import { type ProposalRevisionRouteContext, proposalRevisionScopeSchema } from "../revision-scope";

const maxRequestBytes = 16 * 1024;

export async function GET(request: Request, context: ProposalRevisionRouteContext) {
  return handleRequest(request, context, "read");
}

export async function POST(request: Request, context: ProposalRevisionRouteContext) {
  if (!isSameOriginFactoryOAuthPost(request)) {
    return privateError("Send this request from Wallie.", 403);
  }
  return handleRequest(request, context, "start");
}

async function handleRequest(
  request: Request,
  { params }: ProposalRevisionRouteContext,
  action: "read" | "start",
) {
  try {
    const revision = proposalRevisionScopeSchema.safeParse(await params);
    if (!revision.success) {
      return privateError("Provide a valid improvement proposal and revision ID.", 400);
    }
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const scope = {
      workspaceId: context.workspaceId,
      factoryId: context.factoryId,
      actorUserId: context.access.user.id,
      ...revision.data,
      signal: request.signal,
    };

    if (action === "read") {
      const validation = await readFactoryImprovementValidation({
        ...scope,
        client: createSupabaseAdminClient(),
      });
      return validation
        ? privateJson({ validation })
        : privateError("No comparison is available for this proposal revision.", 404);
    }

    const limit = await enforceRateLimit(
      "improvementProposals",
      `${context.workspaceId}:${context.access.user.id}`,
    );
    if (limit.response) return limit.response;
    const command = await readBenchmarkCommand(
      request,
      factoryImprovementValidationCommandSchema,
      "Check the frozen suites, ordered candidates, execution limits, and acceptance thresholds.",
      maxRequestBytes,
    );
    if (!command.ok) return command.response;

    const { validation, replay } = await startFactoryImprovementValidation(
      { ...scope, client: createSupabaseAdminClient() },
      command.data,
    );
    if (!replay) await wakeWorker();
    return privateJson({ validation }, replay ? 200 : 201);
  } catch (error) {
    return validationFailure(error);
  }
}

function validationFailure(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  switch (code) {
    case "42501":
      return privateError("Only a factory manager can access proposal validation.", 403);
    case "P0002":
    case "PT404":
      return privateError("The proposal revision or its comparison is unavailable.", 404);
    case "P0011":
    case "PT409":
      return privateError(
        "The proposal, active base, or comparison changed. Reload and retry.",
        409,
      );
    case "PT412":
      return privateError("Select currently qualified Workerd benchmark configurations.", 412);
    case "22023":
    case "PT422":
      return privateError(
        "Review the exact suites, scorer, candidates, and acceptance thresholds.",
        422,
      );
    default:
      return privateError("Could not process the proposal comparison.", 500);
  }
}
