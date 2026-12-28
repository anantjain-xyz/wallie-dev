import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { isSameOriginFactoryOAuthPost } from "@/lib/factory-oauth/browser-auth";
import {
  publishFactoryImprovement,
  readFactoryImprovementPublication,
} from "@/lib/factory-proposals/publication-server";
import { readBoundedRequestBytes } from "@/lib/http/bounded-json-body";
import { privateError, privateJson } from "@/lib/http/private-json";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import { type ProposalRevisionRouteContext, proposalRevisionScopeSchema } from "../revision-scope";

export const maxDuration = 120;

export async function GET(request: Request, context: ProposalRevisionRouteContext) {
  return handleRequest(request, context, "read");
}

export async function POST(request: Request, context: ProposalRevisionRouteContext) {
  if (!isSameOriginFactoryOAuthPost(request))
    return privateError("Send this request from Wallie.", 403);
  return handleRequest(request, context, "publish");
}

async function handleRequest(
  request: Request,
  { params }: ProposalRevisionRouteContext,
  action: "read" | "publish",
) {
  if (new URL(request.url).search) return privateError("Unexpected publication query.", 400);
  try {
    const revision = proposalRevisionScopeSchema.safeParse(await params);
    if (!revision.success)
      return privateError("Provide a valid improvement proposal and revision ID.", 400);
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const actorUserId = context.access.user.id;

    if (action === "publish") {
      const limit = await enforceRateLimit(
        "improvementProposals",
        `${context.workspaceId}:${actorUserId}`,
      );
      if (limit.response) return limit.response;
      if (request.body && !(await readBoundedRequestBytes(request, 0)).ok)
        return privateError("Send publication requests without a body.", 400);
    }

    const scope = {
      client: createSupabaseAdminClient(),
      workspaceId: context.workspaceId,
      factoryId: context.factoryId,
      actorUserId,
      ...revision.data,
      signal: request.signal,
    };
    if (action === "read") {
      const publication = await readFactoryImprovementPublication(scope);
      return publication
        ? privateJson({ publication })
        : privateError("No publication is available for this proposal revision.", 404);
    }

    const result = await publishFactoryImprovement(scope);
    const status = result.state === "pending" ? 202 : result.replay ? 200 : 201;
    return privateJson(result, status);
  } catch (error) {
    return publicationFailure(error);
  }
}

function publicationFailure(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (
    code === "PT502" ||
    (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
  ) {
    return privateError(
      "Could not confirm publication with GitHub. Retry the same proposal revision.",
      502,
    );
  }
  switch (code) {
    case "42501":
      return privateError("Only a factory manager can access improvement publication.", 403);
    case "P0002":
      return privateError("The proposal revision or its publication is unavailable.", 404);
    case "P0011":
    case "PT409":
      return privateError(
        "The proposal, active base, or publication identity changed. Reload and retry.",
        409,
      );
    case "22023":
    case "PT422":
      return privateError(
        "Publication requires a dedicated repository target and qualified comparisons.",
        422,
      );
    default:
      return privateError("Could not process improvement publication.", 500);
  }
}
