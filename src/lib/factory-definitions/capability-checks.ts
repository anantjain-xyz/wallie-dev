import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";
import { getDefinitionRuntimeCheck } from "@/lib/sandbox-capabilities/definition-check";
import {
  completeSandboxCapabilityCheck,
  startSandboxCapabilityCheck,
  type FactoryCapabilityCandidate,
} from "@/lib/sandbox-capabilities/server";
import type { Database } from "@/lib/supabase/database.types";

import type { CompiledFactoryDefinition } from "./compiler";
import { connectedSandboxRevision } from "./connection-checks";
import { factoryWritableRepositoryIds } from "./repository-bindings";
import {
  selectFactory,
  selectStoredFactoryDefinition,
  type FactoryDefinitionTarget,
} from "./storage";
import { factoryDefinitionRuntimes, type FactoryStageAgent } from "./stage-agent";
import { readVerifiedFactoryDefinition } from "./stored-definition";

type CheckScope = {
  admin: SupabaseClient<Database>;
  workspaceId: string;
  factoryId?: string;
  target: FactoryDefinitionTarget;
  repositoryId?: string;
  /** A runtime the definition declares. Defaults to the definition agent. */
  runtime?: Pick<FactoryStageAgent, "provider" | "model">;
};
type CheckFailure = {
  ok: false;
  status: 400 | 403 | 404 | 409 | 422 | 500;
  error: string;
};

export async function readFactoryDefinitionCapabilityCheck(
  scope: CheckScope,
): Promise<CheckFailure | { ok: true; check: SandboxCapabilityCheckState | null }> {
  try {
    const stored = await loadStoredDefinition(scope);
    if (!stored) return unavailableDefinition();
    const bundle = readVerifiedFactoryDefinition(stored.definition_json, stored.canonical_digest);
    if (!bundle) return invalidDefinition();
    const repositoryId = selectCheckRepository(bundle, scope.repositoryId);
    if (!repositoryId) return unavailableRepository();
    const runtime = selectCheckRuntime(bundle, scope.runtime);
    if (!runtime) return unavailableRuntime();
    const provider = bundle.sandboxProvider;
    const revision = await connectedSandboxRevision(scope.admin, scope.workspaceId, provider);
    return {
      ok: true,
      check: await getDefinitionRuntimeCheck({
        client: scope.admin,
        workspaceId: scope.workspaceId,
        repositoryId,
        definitionDigest: stored.canonical_digest,
        agent: runtime,
        connection: { provider, revision },
      }),
    };
  } catch (error) {
    return checkFailure(error);
  }
}

export async function startFactoryDefinitionCapabilityCheck(
  scope: CheckScope & { actorUserId: string },
): Promise<
  CheckFailure | { ok: true; check: SandboxCapabilityCheckState; complete: () => Promise<unknown> }
> {
  const { admin, workspaceId, actorUserId } = scope;
  try {
    const stored = await loadStoredDefinition(scope);
    if (!stored) return unavailableDefinition();
    const bundle = readVerifiedFactoryDefinition(stored.definition_json, stored.canonical_digest);
    if (!bundle) return invalidDefinition();
    // The reservation checks current access to the selected writer and sandbox.
    // A probe of that runtime does not need the other resources used by execution.
    const { sandboxProvider } = bundle;
    const repositoryId = selectCheckRepository(bundle, scope.repositoryId);
    if (!repositoryId) return unavailableRepository();
    const agent = selectCheckRuntime(bundle, scope.runtime);
    if (!agent) return unavailableRuntime();
    const candidate: FactoryCapabilityCandidate = {
      agent,
      definitionDigest: stored.canonical_digest,
      executionIdentity: bundle.executionGrant ? "service-principal" : "human",
      sandboxProvider,
    };
    const { check, repository } = await startSandboxCapabilityCheck({
      admin,
      workspaceId,
      repositoryId,
      candidate: { ...candidate, actorUserId },
    });
    return {
      ok: true,
      check,
      complete: () =>
        completeSandboxCapabilityCheck({
          admin,
          workspaceId,
          userId: actorUserId,
          checkId: check.id,
          repository,
          startedAt: check.checkedAt,
          candidate: { ...candidate, connectionRevision: check.sandboxConnectionRevision ?? null },
        }),
    };
  } catch (error) {
    return checkFailure(error);
  }
}

function selectCheckRepository(bundle: CompiledFactoryDefinition, requestedId?: string) {
  const id = requestedId ?? bundle.repositoryId;
  return factoryWritableRepositoryIds(bundle).includes(id) ? id : null;
}

function selectCheckRuntime(
  bundle: CompiledFactoryDefinition,
  requested?: Pick<FactoryStageAgent, "provider" | "model">,
) {
  const { provider, model } = requested ?? bundle.agent;
  const declared = factoryDefinitionRuntimes(bundle).some(
    (runtime) => runtime.provider === provider && runtime.model === model,
  );
  return declared ? { provider, model } : null;
}

function unavailableRuntime(): CheckFailure {
  return {
    ok: false,
    status: 422,
    error: "Choose an agent runtime declared by this factory definition.",
  };
}

function unavailableRepository(): CheckFailure {
  return {
    ok: false,
    status: 422,
    error: "Choose a writable repository from this factory definition.",
  };
}

async function loadStoredDefinition({ admin, workspaceId, factoryId, target }: CheckScope) {
  const { data: factory, error: factoryError } = await selectFactory(admin, workspaceId, factoryId);
  if (factoryError) throw factoryError;
  if (!factory) return null;
  const { data, error } = await selectStoredFactoryDefinition(
    admin,
    workspaceId,
    factory.id,
    target,
  );
  if (error) throw error;
  return data;
}

function invalidDefinition(): CheckFailure {
  return {
    ok: false,
    status: 422,
    error: "Review the saved definition before checking its runtime.",
  };
}

function unavailableDefinition(): CheckFailure {
  return {
    ok: false,
    status: 404,
    error: "The requested factory definition record is unavailable.",
  };
}

function checkFailure(error: unknown): CheckFailure {
  const code = typeof error === "object" && error && "code" in error ? error.code : null;
  switch (code) {
    case "42501":
      return { ok: false, status: 403, error: "Active workspace manager access is required." };
    case "P0002":
      return unavailableDefinition();
    case "PT409":
    case "P0010":
      return {
        ok: false,
        status: 409,
        error: "Workspace or sandbox access is changing. Retry the check shortly.",
      };
    case "PT422":
      return {
        ok: false,
        status: 422,
        error: "Connect the selected repository and sandbox before checking this definition.",
      };
    default:
      return {
        ok: false,
        status: 500,
        error: "Could not load or run the factory capability check.",
      };
  }
}
