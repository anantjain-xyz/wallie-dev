import { z } from "zod";

import {
  createFactorySchema,
  FACTORY_SLUG_TAKEN,
  FACTORY_SLUG_TAKEN_MESSAGE,
} from "@/lib/factories/contracts";
import { createFactory, factoryErrorStatus, listFactoryScope } from "@/lib/factories/scope";
import { privateError, privateJson } from "@/lib/http/private-json";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ workspaceId: string }> };

const workspaceIdSchema = z.string().uuid();

export async function GET(_request: Request, { params }: RouteContext) {
  const workspaceId = workspaceIdSchema.safeParse((await params).workspaceId);
  if (!workspaceId.success) return privateError("Invalid workspace id.", 400);

  const access = await requireWorkspaceAccessById(workspaceId.data);
  if (!access.ok) return privateError(access.error, access.status);

  try {
    const factories = await listFactoryScope(
      createSupabaseAdminClient(),
      access.context.workspace.id,
      access.context.user.id,
    );
    return privateJson({ factories });
  } catch {
    return privateError("Could not load factory scope.", 500);
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  const workspaceId = workspaceIdSchema.safeParse((await params).workspaceId);
  if (!workspaceId.success) return privateError("Invalid workspace id.", 400);

  const access = await requireWorkspaceAccessById(workspaceId.data, { requireManager: true });
  if (!access.ok) return privateError(access.error, access.status);

  const body = createFactorySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return privateError(
      "Enter a factory name and a slug using lowercase letters, numbers, and single hyphens.",
      400,
    );
  }

  try {
    const factory = await createFactory(createSupabaseAdminClient(), {
      workspaceId: access.context.workspace.id,
      actorUserId: access.context.user.id,
      name: body.data.name,
      slug: body.data.slug,
    });
    return privateJson({ factory }, 201);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "23505") {
      return privateJson({ code: FACTORY_SLUG_TAKEN, error: FACTORY_SLUG_TAKEN_MESSAGE }, 409);
    }
    return privateError("Could not create the factory.", factoryErrorStatus(code));
  }
}
