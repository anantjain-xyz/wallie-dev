import { loadFactoryInboxCounts } from "@/lib/factories/inbox";
import { factoryInboxCountsQuerySchema } from "@/lib/factories/inbox-schema";
import { factoryResponseHeaders as headers } from "@/lib/factories/route-context";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export const preferredRegion = "home";

export async function GET(request: Request) {
  const search = new URL(request.url).searchParams;
  const entries = Object.fromEntries(search);
  const query = factoryInboxCountsQuerySchema.safeParse(entries);
  if (!query.success || Object.keys(entries).length !== search.size) {
    return Response.json({ error: "Invalid Inbox counts request." }, { status: 400, headers });
  }

  try {
    const { workspaceId, factoryId } = query.data;
    const access = await requireWorkspaceAccessById(workspaceId);
    if (!access.ok) {
      return Response.json({ error: access.error }, { status: access.status, headers });
    }

    const counts = await loadFactoryInboxCounts({
      supabase: access.context.supabase,
      workspaceId: access.context.workspace.id,
      factoryId,
    });
    return counts
      ? Response.json(counts, { headers })
      : Response.json(
          { code: "factory_unavailable", error: "Inbox not found." },
          { status: 404, headers },
        );
  } catch {
    return Response.json({ error: "Could not load Inbox counts." }, { status: 500, headers });
  }
}
