import { z } from "zod/v4";

import { ownSlackLinksSchema, unlinkOwnSlackSchema } from "@/lib/connectors/slack/contracts";
import { factoryResponseHeaders as headers } from "@/lib/factories/route-context";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export const preferredRegion = "home";

type RouteContext = { params: Promise<{ workspaceId: string }> };

function failure(status: number, error: string) {
  return Response.json({ error }, { status, headers });
}

async function resolveMember(params: RouteContext["params"]) {
  const workspaceId = z.uuid().safeParse((await params).workspaceId);
  if (!workspaceId.success) {
    return { ok: false as const, response: failure(400, "Invalid workspace ID.") };
  }
  const access = await requireWorkspaceAccessById(workspaceId.data);
  if (!access.ok) return { ok: false as const, response: failure(access.status, access.error) };
  return { ok: true as const, supabase: access.context.supabase, workspaceId: workspaceId.data };
}

/**
 * The signed-in member's own Slack links in this workspace. They belong to the
 * member, so this needs no factory: the member's own client calls RPCs that
 * take the person from the session. Installing Slack and starting a new link
 * stay on the factory's connector route.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const member = await resolveMember(params);
    if (!member.ok) return member.response;
    const { data, error } = await member.supabase.rpc("list_own_slack_links", {
      p_workspace_id: member.workspaceId,
    });
    if (error) throw error;
    const links = data.map((row) => ({
      id: row.link_id,
      userId: row.slack_user_id,
      installationId: row.installation_id,
      teamId: row.team_id,
      teamName: row.team_name,
    }));
    return Response.json(ownSlackLinksSchema.parse({ links }), { headers });
  } catch {
    return failure(503, "Slack accounts are unavailable.");
  }
}

/** Unlinks one of the member's own Slack accounts. Repeating it answers `revoked: false`. */
export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    const member = await resolveMember(params);
    if (!member.ok) return member.response;
    const raw = await readBoundedJsonBody(request, 256);
    const command = raw.ok ? unlinkOwnSlackSchema.safeParse(raw.body) : null;
    if (!command?.success) return failure(400, "Choose the Slack account to unlink.");
    const { data, error } = await member.supabase.rpc("revoke_own_slack_link", {
      p_workspace_id: member.workspaceId,
      p_link_id: command.data.linkId,
    });
    if (error?.code === "P0002" || error?.code === "42501") {
      return failure(404, "Your Slack identity link is unavailable.");
    }
    if (error?.code === "P0010") return failure(409, "Workspace deletion is in progress.");
    if (error) throw error;
    return Response.json({ revoked: data }, { headers });
  } catch {
    return failure(503, "Could not unlink your Slack account.");
  }
}
