import { z } from "zod";

import {
  FACTORY_SLUG_CHANGED,
  FACTORY_SLUG_TAKEN,
  FACTORY_SLUG_TAKEN_MESSAGE,
} from "@/lib/factories/contracts";
import {
  archiveAdditionalFactory,
  factoryErrorStatus,
  factoryManagementCommandSchema,
  renameFactory,
  restoreFactory,
  setFactorySlug,
} from "@/lib/factories/scope";
import { privateError, privateJson } from "@/lib/http/private-json";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ factoryId: string; workspaceId: string }> };

const uuidSchema = z.string().uuid();

export async function PATCH(request: Request, { params }: RouteContext) {
  const { factoryId, workspaceId } = await params;
  if (!uuidSchema.safeParse(workspaceId).success || !uuidSchema.safeParse(factoryId).success) {
    return privateError("Invalid factory id.", 400);
  }

  const access = await requireWorkspaceAccessById(workspaceId);
  if (!access.ok) return privateError(access.error, access.status);

  const command = factoryManagementCommandSchema.safeParse(await request.json().catch(() => null));
  if (!command.success) {
    return privateError("Use a rename, set-slug, archive, or restore command.", 400);
  }

  try {
    const admin = createSupabaseAdminClient();
    const input = { actorUserId: access.context.user.id, factoryId, workspaceId };
    switch (command.data.action) {
      case "archive":
        return privateJson({
          factory: await archiveAdditionalFactory(admin, {
            ...input,
            reason: command.data.reason ?? null,
          }),
        });
      case "restore":
        return privateJson({ factory: await restoreFactory(admin, input) });
      case "rename":
        return privateJson({
          factory: await renameFactory(admin, {
            ...input,
            expectedName: command.data.expectedName,
            name: command.data.name,
          }),
        });
      case "set-slug":
        return privateJson({
          factory: await setFactorySlug(admin, {
            ...input,
            expectedSlug: command.data.expectedSlug,
            slug: command.data.slug,
          }),
        });
    }
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    const action = command.data.action;
    const status = factoryErrorStatus(code);
    if (action === "set-slug") {
      if (code === "23505" || code === "PT409") {
        return privateJson(
          code === "23505"
            ? { code: FACTORY_SLUG_TAKEN, error: FACTORY_SLUG_TAKEN_MESSAGE }
            : {
                code: FACTORY_SLUG_CHANGED,
                error: "The factory slug changed. Discard your edit to load the saved slug.",
              },
          status,
        );
      }
      if (code === "P0011") {
        return privateError("Restore the factory before editing its slug.", status);
      }
      return privateError("Could not save the factory slug.", status);
    }
    if (code === "PT409" && action === "rename") {
      return privateError(
        "The factory name changed. Discard your edit to load the saved name.",
        status,
      );
    }
    if (code === "PT409") {
      return privateError("The factory is already in the requested state.", status);
    }
    if (code === "23514" && action === "archive") {
      return privateError("The workspace default factory cannot be archived.", status);
    }
    if (code === "P0011" && action === "rename") {
      return privateError("Restore the factory before renaming it.", status);
    }
    return privateError(`Could not ${action} the factory.`, status);
  }
}
