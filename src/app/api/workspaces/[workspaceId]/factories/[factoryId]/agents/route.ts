import { errorCode } from "@/lib/error-code";
import { createFactoryAgentSchema } from "@/lib/factory-agents/contracts";
import {
  factoryResponseHeaders as headers,
  resolveFactoryRouteContext,
} from "@/lib/factories/route-context";
import { createFactoryAgent } from "@/lib/factory-agents/service";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type RouteContext = { params: Promise<{ workspaceId: string; factoryId: string }> };

export async function POST(request: Request, { params }: RouteContext) {
  const context = await resolveFactoryRouteContext(params);
  if (!context.ok) return context.response;
  const command = createFactoryAgentSchema.safeParse(await request.json().catch(() => null));
  if (!command.success)
    return Response.json(
      { error: "Enter an agent name, identifier, and valid prompt." },
      { status: 400, headers },
    );
  try {
    const revision = await createFactoryAgent(createSupabaseAdminClient(), {
      ...context,
      actorUserId: context.access.user.id,
      ...command.data,
    });
    return Response.json({ revision }, { status: 201, headers });
  } catch (error) {
    const code = errorCode(error);
    return Response.json(
      code === "23505"
        ? {
            code: "identifier_in_use",
            error:
              "This identifier is already in use in this factory. Choose a different identifier.",
          }
        : { error: "Could not create the agent." },
      { status: factoryErrorStatus(code), headers },
    );
  }
}
