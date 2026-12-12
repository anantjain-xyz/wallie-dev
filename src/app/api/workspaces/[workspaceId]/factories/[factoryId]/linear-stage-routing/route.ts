import { factoryLinearStageRoutingUpdateSchema } from "@/lib/linear-routing/contracts";
import {
  readFactoryLinearStageRouting,
  saveFactoryLinearStageRouting,
} from "@/lib/linear-routing/server";
import {
  factoryResponseHeaders as headers,
  resolveFactoryRouteContext,
} from "@/lib/factories/route-context";
import { factoryErrorStatus } from "@/lib/factories/scope";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type RouteContext = {
  params: Promise<{ workspaceId: string; factoryId: string }>;
};

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

/** A factory's Linear stage routing, its stage options and the viewer's manage access. */
export async function GET(_request: Request, { params }: RouteContext) {
  const context = await resolveFactoryRouteContext(params);
  if (!context.ok) return context.response;
  try {
    const view = await readFactoryLinearStageRouting({
      actorUserId: context.access.user.id,
      admin: createSupabaseAdminClient(),
      factoryId: context.factoryId,
      workspaceId: context.workspaceId,
    });
    return Response.json(view, { headers });
  } catch (error) {
    return Response.json(
      { error: "Linear stage routing is unavailable." },
      { status: factoryErrorStatus(errorCode(error)), headers },
    );
  }
}

export async function PUT(request: Request, { params }: RouteContext) {
  const context = await resolveFactoryRouteContext(params);
  if (!context.ok) return context.response;
  const parsed = factoryLinearStageRoutingUpdateSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid Linear stage routing." },
      { status: 400, headers },
    );
  }
  try {
    const routing = await saveFactoryLinearStageRouting({
      actorUserId: context.access.user.id,
      admin: createSupabaseAdminClient(),
      factoryId: context.factoryId,
      routing: parsed.data,
      workspaceId: context.workspaceId,
    });
    return Response.json({ routing }, { headers });
  } catch (error) {
    const code = errorCode(error);
    const message =
      code === "PT409"
        ? "The published pipeline changed. Reload the routing options before saving."
        : code === "PT422"
          ? "Route targets must be part of the factory's active pipeline."
          : code === "42501"
            ? "Factory manager access is required."
            : code === "P0011"
              ? "Restore this factory before changing its routing."
              : "Couldn’t save Linear stage routing.";
    return Response.json({ error: message }, { status: factoryErrorStatus(code), headers });
  }
}
