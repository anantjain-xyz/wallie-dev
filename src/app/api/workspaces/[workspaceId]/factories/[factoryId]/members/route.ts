import { z } from "zod";

import { errorCode } from "@/lib/error-code";
import {
  factoryErrorStatus,
  grantFactoryMembership,
  grantFactoryMembershipSchema,
  revokeFactoryMembership,
  revokeFactoryMembershipSchema,
} from "@/lib/factories/scope";
import { privateError, privateJson } from "@/lib/http/private-json";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById, type WorkspaceAccessContext } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ factoryId: string; workspaceId: string }> };
type ResolvedContext =
  | { ok: false; response: Response }
  | {
      ok: true;
      access: { context: WorkspaceAccessContext };
      factoryId: string;
      workspaceId: string;
    };

const uuidSchema = z.string().uuid();

async function resolveContext(params: RouteContext["params"]): Promise<ResolvedContext> {
  const { factoryId, workspaceId } = await params;
  if (!uuidSchema.safeParse(workspaceId).success || !uuidSchema.safeParse(factoryId).success) {
    return { ok: false, response: privateError("Invalid factory id.", 400) };
  }
  const access = await requireWorkspaceAccessById(workspaceId);
  if (!access.ok) return { ok: false, response: privateError(access.error, access.status) };
  return { access, factoryId, ok: true, workspaceId };
}

function membershipFailure(error: unknown, verb: "save" | "remove") {
  const code = errorCode(error);
  return privateError(
    code === "P0011"
      ? "Restore the factory before changing access."
      : code === "23514"
        ? "Assign another factory manager before removing or changing this role."
        : `Couldn’t ${verb} factory access. Reload the page before trying again.`,
    factoryErrorStatus(code),
  );
}

export async function POST(request: Request, { params }: RouteContext): Promise<Response> {
  const context = await resolveContext(params);
  if (!context.ok) return context.response;

  const body = grantFactoryMembershipSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return privateError("Provide a workspace member id and a manager or member role.", 400);
  }

  try {
    const membership = await grantFactoryMembership(createSupabaseAdminClient(), {
      workspaceId: context.workspaceId,
      factoryId: context.factoryId,
      actorUserId: context.access.context.user.id,
      memberId: body.data.memberId,
      role: body.data.role,
    });
    return privateJson({ membership }, 201);
  } catch (error) {
    return membershipFailure(error, "save");
  }
}

export async function DELETE(request: Request, { params }: RouteContext): Promise<Response> {
  const context = await resolveContext(params);
  if (!context.ok) return context.response;

  const body = revokeFactoryMembershipSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return privateError("Provide a workspace member id.", 400);

  try {
    const membership = await revokeFactoryMembership(createSupabaseAdminClient(), {
      workspaceId: context.workspaceId,
      factoryId: context.factoryId,
      actorUserId: context.access.context.user.id,
      memberId: body.data.memberId,
      reason: body.data.reason ?? null,
    });
    return privateJson({ membership });
  } catch (error) {
    return membershipFailure(error, "remove");
  }
}
