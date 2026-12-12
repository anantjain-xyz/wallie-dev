import { z } from "zod";

import {
  credentialReadinessStatus,
  sandboxReadinessStatus,
  type EffectiveCredentialStatus,
  type EffectiveSandboxStatus,
  type FactoryEffectiveCredentialsResponse,
} from "@/lib/factory-definitions/effective-credentials-contracts";
import type { ProfileReadiness } from "@/lib/factory-definitions/execution-profile-contracts";
import { checkFactoryDefinitionReadiness } from "@/lib/factory-definitions/execution-profile-readiness";
import {
  selectCurrentFactoryActivation,
  selectFactory,
  selectStoredFactoryDefinition,
} from "@/lib/factory-definitions/storage";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { workspaceIdParamsSchema } from "@/lib/workspaces";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const paramsSchema = workspaceIdParamsSchema.extend({ factoryId: z.string().uuid() });
const headers = { "Cache-Control": "private, no-store" };

function respond(body: unknown, status = 200) {
  return Response.json(body, { headers, status });
}

function credentialStatus(readiness: ProfileReadiness): EffectiveCredentialStatus {
  return readiness.status === "unavailable"
    ? "profile_unavailable"
    : credentialReadinessStatus(readiness.credential);
}

function sandboxStatus(readiness: ProfileReadiness): EffectiveSandboxStatus {
  return readiness.status === "unavailable"
    ? "profile_unavailable"
    : sandboxReadinessStatus(readiness.sandbox);
}

/**
 * Effective credentials of a factory's live release for the signed-in member.
 * Any member who can see the factory may read it: the factory and its release
 * are read through RLS, and the readiness checks read metadata only, never
 * key material. Workspace managers also get sandbox readiness.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ workspaceId: string; factoryId: string }> },
) {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return respond({ error: "Select a factory." }, 400);

  try {
    const access = await requireWorkspaceAccessById(parsed.data.workspaceId);
    if (!access.ok) return respond({ error: access.error }, access.status);
    const { currentMember, supabase, workspace } = access.context;
    const workspaceId = workspace.id;
    const isManager = currentMember.role === "owner" || currentMember.role === "admin";

    const { data: factory, error: factoryError } = await selectFactory(
      supabase,
      workspaceId,
      parsed.data.factoryId,
    );
    if (factoryError) throw factoryError;
    if (!factory) return respond({ error: "Factory unavailable." }, 404);

    const { data: activation, error: activationError } = await selectCurrentFactoryActivation(
      supabase,
      workspaceId,
      factory.id,
    );
    if (activationError) throw activationError;
    if (!activation) {
      return respond({ release: null } satisfies FactoryEffectiveCredentialsResponse);
    }

    const { data: revision, error: revisionError } = await selectStoredFactoryDefinition(
      supabase,
      workspaceId,
      factory.id,
      { kind: "revision", id: activation.revision_id },
    );
    if (revisionError) throw revisionError;
    const definition = revision
      ? readVerifiedFactoryDefinition(revision.definition_json, revision.canonical_digest)
      : null;
    if (!revision || !definition) {
      return respond({ error: "Live release unavailable." }, 422);
    }

    const { profile, readiness, stageRuntimes } = await checkFactoryDefinitionReadiness({
      admin: createSupabaseAdminClient(),
      definition,
      digest: revision.canonical_digest,
      factoryId: factory.id,
      viewerMemberId: currentMember.id,
      workspaceId,
    });
    const runtimes = [{ profile, readiness }, ...stageRuntimes].map((runtime) => ({
      provider: runtime.profile.provider,
      model: runtime.profile.model,
      credential: credentialStatus(runtime.readiness),
      ...(isManager ? { sandbox: sandboxStatus(runtime.readiness) } : {}),
    }));

    return respond({
      release: {
        activationNumber: activation.activation_number,
        mode: profile.credentialAuthority.kind === "service" ? "service" : "member",
        sandboxProvider: profile.sandboxProvider,
        runtimes,
        ...(isManager
          ? { manager: { revisionId: revision.id, repositoryId: definition.repositoryId } }
          : {}),
      },
    } satisfies FactoryEffectiveCredentialsResponse);
  } catch {
    return respond({ error: "Could not load the factory’s effective credentials." }, 500);
  }
}
