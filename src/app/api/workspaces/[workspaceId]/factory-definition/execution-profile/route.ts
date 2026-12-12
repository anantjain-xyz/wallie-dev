import { z } from "zod";

import type { FactoryEditorExecutionProfileResponse } from "@/lib/factory-definitions/execution-profile-contracts";
import { checkFactoryDefinitionReadiness } from "@/lib/factory-definitions/execution-profile-readiness";
import {
  factoryDefinitionRouteParamsSchema,
  type FactoryDefinitionRouteContext,
} from "@/lib/factory-definitions/route-params";
import { selectFactory, selectStoredFactoryDefinition } from "@/lib/factory-definitions/storage";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const idSchema = z.string().uuid();
const targetQuery = z.union([
  z
    .object({ draftId: idSchema })
    .strict()
    .transform(({ draftId }) => ({ kind: "draft" as const, id: draftId })),
  z
    .object({ revisionId: idSchema })
    .strict()
    .transform(({ revisionId }) => ({ kind: "revision" as const, id: revisionId })),
]);
const headers = { "Cache-Control": "private, no-store" };

function respond(body: unknown, status = 200) {
  return Response.json(body, { headers, status });
}

export async function GET(request: Request, { params }: FactoryDefinitionRouteContext) {
  const workspace = factoryDefinitionRouteParamsSchema.safeParse(await params);
  const search = new URL(request.url).searchParams;
  const target = targetQuery.safeParse(Object.fromEntries(search));
  if (!workspace.success || search.size !== 1 || !target.success) {
    return respond({ error: "Select one saved factory definition." }, 400);
  }

  try {
    const access = await requireWorkspaceAccessById(workspace.data.workspaceId, {
      requireManager: true,
    });
    if (!access.ok) return respond({ error: access.error }, access.status);
    const { currentMember, supabase, workspace: authorized } = access.context;
    const workspaceId = authorized.id;
    const { data: factory, error: factoryError } = await selectFactory(
      supabase,
      workspaceId,
      workspace.data.factoryId,
    );
    if (factoryError) throw factoryError;
    if (!factory) return respond({ error: "Factory unavailable." }, 404);

    const { data: targetRow, error: targetError } = await selectStoredFactoryDefinition(
      supabase,
      workspaceId,
      factory.id,
      target.data,
    );
    if (targetError) throw targetError;
    if (!targetRow) return respond({ error: "Saved factory definition unavailable." }, 404);
    const definition = readVerifiedFactoryDefinition(
      targetRow.definition_json,
      targetRow.canonical_digest,
    );
    if (!definition) return respond({ error: "Saved factory definition unavailable." }, 422);

    const {
      profile: effective,
      readiness,
      stageRuntimes,
    } = await checkFactoryDefinitionReadiness({
      admin: createSupabaseAdminClient(),
      definition,
      digest: targetRow.canonical_digest,
      factoryId: factory.id,
      viewerMemberId: currentMember.id,
      workspaceId,
    });
    const authority = effective.credentialAuthority;
    return respond({
      profile: {
        provider: effective.provider,
        model: effective.model,
        effort: effective.effort,
        sandboxProvider: effective.sandboxProvider,
        credentialAuthority:
          authority.kind === "human"
            ? authority
            : {
                kind: authority.kind,
                grantId: authority.grantId,
                grantVersion: authority.grantVersion,
                bindingId: authority.bindingId,
              },
      },
      readiness,
      ...(stageRuntimes.length
        ? {
            stageRuntimes: stageRuntimes.map(({ stageIds, profile, readiness }) => ({
              provider: profile.provider,
              model: profile.model,
              effort: profile.effort,
              stageIds,
              readiness,
            })),
          }
        : {}),
    } satisfies FactoryEditorExecutionProfileResponse);
  } catch {
    return respond({ error: "Could not load the effective execution profile." }, 500);
  }
}
