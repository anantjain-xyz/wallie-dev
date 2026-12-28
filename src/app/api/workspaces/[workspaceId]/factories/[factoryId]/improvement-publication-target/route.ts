import { errorCode } from "@/lib/error-code";
import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { isSameOriginFactoryOAuthPost } from "@/lib/factory-oauth/browser-auth";
import { improvementPublicationTargetCommandSchema } from "@/lib/factory-proposals/publication-contracts";
import { setFactoryImprovementPublicationTarget } from "@/lib/factory-proposals/publication-server";
import { readPrivateCommand } from "@/lib/http/private-command";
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

    const command = await readPrivateCommand(
      request,
      improvementPublicationTargetCommandSchema,
      maxRequestBytes,
      {
        tooLarge: "The publication target request is too large.",
        notJson: "Send the publication target as JSON.",
        invalid: "Provide the definition repository and base branch.",
      },
    );
    if (!command.ok) return command.response;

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
