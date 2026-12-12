import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { OPENCODE_ZEN_PROVIDER_ID, parseOpenCodeModelId } from "@/lib/agent-config/contracts";
import { readSandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/readiness";
import {
  getEnabledSandboxProviders,
  loadDaytonaSandboxConnectionPreview,
  loadE2BSandboxConnectionPreview,
} from "@/lib/sandbox-connections/server";
import { providerLabel } from "@/lib/sandbox/provider-contract";
import type { Database } from "@/lib/supabase/database.types";
import { loadVercelSandboxConnectionPreview } from "@/lib/vercel-sandbox/server";

import type { CompiledFactoryDefinition } from "./compiler";
import { resolveFactoryExecutionProfile, type FactoryExecutionProfile } from "./execution-profile";
import type {
  CredentialReadiness,
  ProfileReadiness,
  SandboxReadiness,
} from "./execution-profile-contracts";
import { factoryDefinitionRuntimes } from "./stage-agent";

type AdminClient = SupabaseClient<Database>;

const serviceCredentialReasons = {
  binding_missing: "Choose an available service credential binding in Factory Definition.",
  binding_revoked: "Publish a definition with an active service credential binding.",
  grant_unavailable: "Review the factory execution grant and its credential binding.",
} as const;

const providerNames: Record<FactoryExecutionProfile["provider"], string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
};

function serviceUnavailable(
  code: keyof typeof serviceCredentialReasons,
): Extract<CredentialReadiness, { status: "unavailable" }> {
  return { status: "unavailable", reason: serviceCredentialReasons[code], code };
}

/** Check the credential authority of this pinned profile without loading key material. */
export async function checkFactoryProfileCredentialReadiness({
  admin,
  factoryId,
  profile,
  workspaceId,
}: {
  admin: Pick<SupabaseClient<Database>, "rpc">;
  factoryId: string;
  profile: Pick<FactoryExecutionProfile, "credentialAuthority" | "model" | "provider">;
  workspaceId: string;
}): Promise<CredentialReadiness> {
  const { credentialAuthority, model, provider } = profile;
  if (credentialAuthority.kind === "service") {
    const { agentId, bindingId, grantId, grantVersion } = credentialAuthority;
    if (!bindingId || !agentId) return serviceUnavailable("binding_missing");

    const { data, error } = await admin.rpc("check_factory_credential_binding", {
      p_workspace_id: workspaceId,
      p_factory_id: factoryId,
      p_binding_id: bindingId,
      p_execution_grant_id: grantId,
      p_execution_grant_version: grantVersion,
      p_factory_agent_id: agentId,
      p_agent_provider: provider,
      p_agent_model: model,
    });
    if (error) {
      return {
        status: "unavailable",
        reason: "Could not verify the factory service credential binding. Try again.",
        code: "check_error",
      };
    }
    switch (data) {
      case "ready":
        return { status: "ready" };
      case "revoked":
        return serviceUnavailable("binding_revoked");
      case "grant_unavailable":
        return serviceUnavailable("grant_unavailable");
      default:
        return serviceUnavailable("binding_missing");
    }
  }

  if (!credentialAuthority.memberId) {
    return {
      status: "unavailable",
      reason: "An active workspace member must own the session credential.",
      code: "credential_owner_missing",
    };
  }
  const { data, error } = await admin.rpc("check_session_agent_credential", {
    p_workspace_id: workspaceId,
    p_creator_member_id: credentialAuthority.memberId,
    p_agent_provider: provider,
    p_agent_model: model,
  });
  if (error) {
    return {
      status: "unavailable",
      reason: "Could not verify the session owner’s agent credential. Try again.",
      code: "check_error",
    };
  }
  if (data === "ready") return { status: "ready" };

  const openCodeProvider =
    provider === "opencode" ? parseOpenCodeModelId(model)?.providerId : undefined;
  const credentialName = openCodeProvider
    ? `${openCodeProvider === OPENCODE_ZEN_PROVIDER_ID ? "OpenCode Zen" : `OpenCode ${openCodeProvider}`} API key`
    : `${providerNames[provider]} credential`;
  const reconnect = data === "expired" || data === "reconnect_required";
  return {
    status: "unavailable",
    reason: `${reconnect ? "Reconnect" : "Connect"} the session owner’s ${credentialName} in Settings.`,
    code: reconnect ? "credential_reconnect" : "credential_not_connected",
  };
}

/**
 * Check the workspace sandbox connection this profile names and the latest
 * capability check for the primary repository. Reads connection metadata only.
 */
export async function checkFactoryProfileSandboxReadiness({
  admin,
  workspaceId,
  repositoryId,
  digest,
  profile,
}: {
  admin: AdminClient;
  workspaceId: string;
  repositoryId: string;
  digest: string;
  profile: Pick<FactoryExecutionProfile, "provider" | "model" | "sandboxProvider">;
}): Promise<SandboxReadiness> {
  const provider = profile.sandboxProvider;
  const label = providerLabel(provider);
  if (!getEnabledSandboxProviders().includes(provider)) {
    return {
      status: "unavailable",
      reason: `${label} is disabled in this deployment.`,
      code: "sandbox_disabled",
    };
  }

  const loadConnection = {
    daytona: loadDaytonaSandboxConnectionPreview,
    e2b: loadE2BSandboxConnectionPreview,
    vercel: loadVercelSandboxConnectionPreview,
  }[provider];
  const connection = await loadConnection(admin, workspaceId);
  if (connection?.status !== "connected") {
    return {
      status: "unavailable",
      reason: `Connect ${label} in Workspace → Integrations before running this profile.`,
      code: "sandbox_not_connected",
    };
  }

  const state = await readSandboxCapabilityCheckState({
    admin,
    agent: { provider: profile.provider, model: profile.model },
    connection: { provider, revision: connection.connectionRevision ?? connection.updatedAt },
    definitionDigest: digest,
    repositoryId,
    workspaceId,
  });
  switch (state) {
    case "current":
      return { status: "ready" };
    case "failed":
      return {
        status: "unavailable",
        reason: `The latest capability check for the primary repository on ${label} failed. Review it and run it again.`,
        code: "check_failed",
      };
    case "running":
      return {
        status: "unavailable",
        reason: `A capability check for the primary repository on ${label} is still running.`,
        code: "check_running",
      };
    default:
      return {
        status: "unavailable",
        reason: `Run a capability check for the primary repository on ${label}.`,
        code: state === "missing" ? "check_missing" : "check_stale",
      };
  }
}

type ReadinessDefinition = Parameters<typeof resolveFactoryExecutionProfile>[0] &
  Parameters<typeof factoryDefinitionRuntimes>[0] &
  Pick<CompiledFactoryDefinition, "repositoryId">;

/**
 * Readiness of one saved definition for one viewer: the definition runtime,
 * then each stage runtime override. Member-run profiles are checked against
 * `viewerMemberId` only, so the result never describes anyone else's access.
 */
export async function checkFactoryDefinitionReadiness({
  admin,
  definition,
  digest,
  factoryId,
  viewerMemberId,
  workspaceId,
}: {
  admin: AdminClient;
  definition: ReadinessDefinition;
  digest: string;
  factoryId: string;
  viewerMemberId: string;
  workspaceId: string;
}) {
  const check = async (profile: FactoryExecutionProfile): Promise<ProfileReadiness> => {
    if (profile.unavailableReason) {
      return { status: "unavailable", reason: profile.unavailableReason };
    }
    const [credential, sandbox] = await Promise.all([
      checkFactoryProfileCredentialReadiness({ admin, workspaceId, factoryId, profile }),
      checkFactoryProfileSandboxReadiness({
        admin,
        workspaceId,
        repositoryId: definition.repositoryId,
        digest,
        profile,
      }),
    ]);
    return { status: "checked", credential, sandbox };
  };

  const profile = resolveFactoryExecutionProfile(definition, viewerMemberId);
  // Each stage runtime override needs its own credential and capability check.
  const stageProfiles = factoryDefinitionRuntimes(definition)
    .slice(1)
    .map(({ stageIds }) => ({
      stageIds,
      profile: resolveFactoryExecutionProfile(definition, viewerMemberId, stageIds[0]),
    }));
  const [readiness, ...stageReadiness] = await Promise.all([
    check(profile),
    ...stageProfiles.map((stage) => check(stage.profile)),
  ]);
  return {
    profile,
    readiness,
    stageRuntimes: stageProfiles.map((stage, index) => ({
      ...stage,
      readiness: stageReadiness[index],
    })),
  };
}
