import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { isSameOriginFactoryOAuthPost } from "@/lib/factory-oauth/browser-auth";
import { factoryImprovementAdoptionCommandSchema } from "@/lib/factory-proposals/adoption-contracts";
import {
  adoptFactoryImprovement,
  readFactoryImprovementAdoption,
} from "@/lib/factory-proposals/adoption-server";
import { readFactoryImprovementPublication } from "@/lib/factory-proposals/publication-server";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { privateError, privateJson } from "@/lib/http/private-json";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import { type ProposalRevisionRouteContext, proposalRevisionScopeSchema } from "../revision-scope";

export const maxDuration = 120;

const maxRequestBytes = 1024;

export async function GET(request: Request, context: ProposalRevisionRouteContext) {
  return handleRequest(request, context, "read");
}

export async function POST(request: Request, context: ProposalRevisionRouteContext) {
  if (!isSameOriginFactoryOAuthPost(request))
    return privateError("Send this request from Wallie.", 403);
  return handleRequest(request, context, "adopt");
}

async function handleRequest(
  request: Request,
  { params }: ProposalRevisionRouteContext,
  action: "read" | "adopt",
) {
  if (new URL(request.url).search) return privateError("Unexpected adoption query.", 400);
  try {
    const revision = proposalRevisionScopeSchema.safeParse(await params);
    if (!revision.success)
      return privateError("Provide a valid improvement proposal and revision ID.", 400);
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const actorUserId = context.access.user.id;
    const scope = {
      workspaceId: context.workspaceId,
      factoryId: context.factoryId,
      actorUserId,
      ...revision.data,
      signal: request.signal,
    };
    if (action === "read") {
      const privilegedScope = { ...scope, client: createSupabaseAdminClient() };
      const [publication, adoption] = await Promise.all([
        readFactoryImprovementPublication(privilegedScope),
        readFactoryImprovementAdoption(privilegedScope),
      ]);
      return privateJson({ publication, adoption });
    }

    const limit = await enforceRateLimit(
      "improvementProposals",
      `${context.workspaceId}:${actorUserId}`,
    );
    if (limit.response) return limit.response;
    const raw = await readBoundedJsonBody(request, maxRequestBytes);
    if (!raw.ok) {
      if (raw.code === "unsupported_media_type")
        return privateError("Send a JSON adoption command.", 415);
      if (raw.code === "request_too_large")
        return privateError("The adoption command is too large.", 413);
      return privateError("Send a valid adoption command.", 400);
    }
    const command = factoryImprovementAdoptionCommandSchema.safeParse(raw.body);
    if (!command.success) return privateError("Send a valid adoption command.", 400);

    const result = await adoptFactoryImprovement(
      { ...scope, client: createSupabaseAdminClient() },
      command.data,
    );
    return privateJson(result, result.replay ? 200 : 201);
  } catch (error) {
    return adoptionFailure(error);
  }
}

function adoptionFailure(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (
    code === "PT502" ||
    (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
  ) {
    return privateError(
      "Could not finish verifying the reviewed configuration. Retry the same proposal revision.",
      502,
    );
  }
  switch (code) {
    case "42501":
      return privateError("You do not have permission to adopt this improvement.", 403);
    case "P0002":
      return privateError("The proposal revision or its publication is unavailable.", 404);
    case "P0011":
    case "PT409":
      return privateError(
        "The proposal, active base, or reviewed merge changed. Reload and review the current details before retrying.",
        409,
      );
    case "22023":
    case "PT422":
      return privateError(
        "Adoption requires qualified comparisons and a human-reviewed GitHub merge.",
        422,
      );
    default:
      return privateError("Could not process improvement adoption.", 500);
  }
}
