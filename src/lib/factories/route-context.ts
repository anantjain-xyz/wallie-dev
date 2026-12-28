import { z } from "zod";

import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const scopeSchema = z.object({ workspaceId: z.string().uuid(), factoryId: z.string().uuid() });
export const factoryResponseHeaders = { "Cache-Control": "private, no-store" };

export async function resolveFactoryRouteContext(
  params: Promise<unknown>,
  options?: { includeSessionId?: boolean; requireManager?: boolean },
) {
  const scope = scopeSchema.safeParse(await params);
  if (!scope.success) {
    return {
      ok: false as const,
      response: Response.json(
        { error: "Provide a valid workspace and factory ID." },
        { status: 400, headers: factoryResponseHeaders },
      ),
    };
  }
  const access = await requireWorkspaceAccessById(scope.data.workspaceId, options);
  if (!access.ok) {
    return {
      ok: false as const,
      response: Response.json(
        { error: access.error },
        { status: access.status, headers: factoryResponseHeaders },
      ),
    };
  }
  const { data: factory, error } = await access.context.supabase
    .from("factories")
    .select("id, status")
    .eq("workspace_id", scope.data.workspaceId)
    .eq("id", scope.data.factoryId)
    .maybeSingle();
  if (error) throw error;
  if (!factory) {
    return {
      ok: false as const,
      response: Response.json(
        { error: "Factory not found." },
        { status: 404, headers: factoryResponseHeaders },
      ),
    };
  }
  return {
    ok: true as const,
    ...scope.data,
    access: access.context,
    archived: factory.status === "archived",
  };
}
