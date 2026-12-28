import { errorCode } from "@/lib/error-code";
import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { isSameOriginFactoryOAuthPost } from "@/lib/factory-oauth/browser-auth";
import { improvementPublicationTargetCommandSchema } from "@/lib/factory-proposals/publication-contracts";
import { setFactoryImprovementPublicationTarget } from "@/lib/factory-proposals/publication-server";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { privateError, privateJson } from "@/lib/http/private-json";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type Context = { params: Promise<{ workspaceId: string; factoryId: string }> };
const maxRequestBytes = 1024;

export async function POST(request: Request, { params }: Context) {
  if (!isSameOriginFactoryOAuthPost(request))
    return privateError("Send this request from Wallie.", 403);
  if (new URL(request.url).search) return privateError("Unexpected publication target query.", 400);

  try {
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const actorUserId = context.access.user.id;
    const limit = await enforceRateLimit(
      "improvementProposals",
      `${context.workspaceId}:${actorUserId}`,
    );
    if (limit.response) return limit.response;

    const raw = await readBoundedJsonBody(request, maxRequestBytes);
    if (!raw.ok && raw.code === "request_too_large") {
      return privateError("The publication target request is too large.", 413);
    }
    if (!raw.ok && raw.code === "unsupported_media_type") {
      return privateError("Send the publication target as JSON.", 415);
    }
    const command = improvementPublicationTargetCommandSchema.safeParse(raw.ok ? raw.body : null);
    if (!command.success)
      return privateError("Provide the definition repository and base branch.", 400);

    const target = await setFactoryImprovementPublicationTarget(
      {
        client: createSupabaseAdminClient(),
        workspaceId: context.workspaceId,
        factoryId: context.factoryId,
        actorUserId,
        signal: request.signal,
      },
      command.data,
    );
    return privateJson({ target });
  } catch (error) {
    const code = errorCode(error);
    if (
      code === "PT502" ||
      (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
    ) {
      return privateError("Could not confirm the publication target.", 502);
    }
    if (code === "PT422" || code === "22023") {
      return privateError("Choose an active factory repository and a dedicated base branch.", 422);
    }
    return privateError("Could not configure the publication target.", factoryErrorStatus(code));
  }
}
