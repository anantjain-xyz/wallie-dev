import { loadSandboxConnectionFactoryChecks } from "@/lib/factory-definitions/connection-checks";
import { sandboxProviderSchema } from "@/lib/sandbox-connections/contracts";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ provider: string; workspaceId: string }> };

const headers = { "Cache-Control": "private, no-store" };

function errorResponse(error: string, status: number) {
  return Response.json({ error }, { status, headers });
}

/**
 * Factories whose live release or current draft runs on this sandbox provider,
 * with each runtime's capability-check status for the connected revision.
 * Workspace managers only: they operate every factory and are the only people
 * who can run these checks. Reads go through the caller's RLS client.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { provider, workspaceId } = await context.params;
  const parsed = sandboxProviderSchema.safeParse(provider);
  if (!parsed.success) return errorResponse("Unsupported sandbox provider.", 404);

  try {
    const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
    if (!access.ok) return errorResponse(access.error, access.status);

    const result = await loadSandboxConnectionFactoryChecks({
      client: access.context.supabase,
      workspaceId: access.context.workspace.id,
      provider: parsed.data,
    });
    return Response.json(result, { headers });
  } catch {
    return errorResponse("Could not load factory sandbox checks.", 500);
  }
}
