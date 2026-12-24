import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readSandboxCapabilityCheckOutcome } from "./check-status";
import type { SandboxCapabilityReport } from "./contracts";
import { capabilityReportSucceeded } from "./probe";
import type { AgentProvider, SandboxConnection, SandboxProvider } from "@/lib/sandbox/types";
import { providerLabel } from "@/lib/sandbox/provider-contract";
import type { Database } from "@/lib/supabase/database.types";

type AdminClient = SupabaseClient<Database>;

export class SandboxCapabilityCheckStaleError extends Error {
  readonly provider: SandboxProvider;

  constructor(provider: SandboxProvider) {
    super(
      `Run a successful ${providerLabel(provider)} capability check for this repository and agent configuration before starting Wallie.`,
    );
    this.name = "SandboxCapabilityCheckStaleError";
    this.provider = provider;
  }
}

type SandboxCapabilityCheckInput = {
  admin: AdminClient;
  agent: { model: string; provider: AgentProvider };
  connection: Pick<SandboxConnection, "provider" | "revision">;
  definitionDigest?: string;
  qualificationId?: string;
  repositoryId: string;
  workspaceId: string;
};

/**
 * Where the latest applicable capability check stands. Only `current` lets a
 * run start; `failed` means the latest check for this exact runtime did not
 * pass or was interrupted, `running` that it has not finished, `stale` that the latest check was
 * for another connection revision, agent, or qualification, and `missing` that
 * no check exists.
 */
export type SandboxCapabilityCheckState = "current" | "failed" | "running" | "stale" | "missing";

export async function readSandboxCapabilityCheckState(
  input: SandboxCapabilityCheckInput,
): Promise<SandboxCapabilityCheckState> {
  async function latestCheck(digest: string | null, exactRuntime = false) {
    const checks = input.admin
      .from("sandbox_capability_checks")
      .select(
        "id, status, checked_at, capabilities, agent_provider, agent_model, sandbox_provider, sandbox_connection_revision",
      )
      .eq("workspace_id", input.workspaceId)
      .eq("github_repository_id", input.repositoryId);
    const scope = digest
      ? checks.eq("factory_definition_digest", digest)
      : checks.is("factory_definition_digest", null);
    if (exactRuntime) {
      scope
        .eq("sandbox_provider", input.connection.provider)
        .eq("sandbox_connection_revision", input.connection.revision)
        .eq("agent_provider", input.agent.provider)
        .eq("agent_model", input.agent.model);
    }
    const { data, error } = await scope
      .order("checked_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  // Activation can reuse a current live check for the same runtime when there
  // is no candidate-specific check. Unrelated live settings stay out of scope.
  const data = input.definitionDigest
    ? ((await latestCheck(input.definitionDigest, true)) ?? (await latestCheck(null, true)))
    : await latestCheck(null);

  if (!data) return "missing";
  const agentMatch =
    data.agent_provider === input.agent.provider && data.agent_model === input.agent.model;
  const capabilities =
    typeof data.capabilities === "object" && data.capabilities !== null
      ? (data.capabilities as Partial<SandboxCapabilityReport>)
      : {};
  const runtimeMatch =
    (input.qualificationId === undefined || data.id === input.qualificationId) &&
    data.sandbox_provider === input.connection.provider &&
    data.sandbox_connection_revision === input.connection.revision &&
    agentMatch;
  if (!runtimeMatch) return "stale";
  const { status } = readSandboxCapabilityCheckOutcome(data);
  if (status === "running") return "running";
  return status === "success" &&
    capabilityReportSucceeded(capabilities, input.connection.provider, input.agent.provider)
    ? "current"
    : "failed";
}

export async function assertCurrentSandboxCapabilityCheck(
  input: SandboxCapabilityCheckInput,
): Promise<void> {
  if ((await readSandboxCapabilityCheckState(input)) !== "current") {
    throw new SandboxCapabilityCheckStaleError(input.connection.provider);
  }
}
