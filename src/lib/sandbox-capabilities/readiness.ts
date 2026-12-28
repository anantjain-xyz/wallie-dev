import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readSandboxCapabilityCheckOutcome, sandboxCapabilityCheckColumns } from "./check-status";
import type { SandboxCapabilityReport } from "./contracts";
import { latestDefinitionRuntimeCheck } from "./definition-check";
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
  // Without a definition, the repository's latest workspace check must itself match.
  const data = input.definitionDigest
    ? await latestDefinitionRuntimeCheck({
        client: input.admin,
        workspaceId: input.workspaceId,
        repositoryId: input.repositoryId,
        definitionDigest: input.definitionDigest,
        agent: input.agent,
        connection: input.connection,
      })
    : await latestWorkspaceCheck(input);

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

async function latestWorkspaceCheck(input: SandboxCapabilityCheckInput) {
  const { data, error } = await input.admin
    .from("sandbox_capability_checks")
    .select(sandboxCapabilityCheckColumns)
    .eq("workspace_id", input.workspaceId)
    .eq("github_repository_id", input.repositoryId)
    .is("factory_definition_digest", null)
    .order("checked_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function assertCurrentSandboxCapabilityCheck(
  input: SandboxCapabilityCheckInput,
): Promise<void> {
  if ((await readSandboxCapabilityCheckState(input)) !== "current") {
    throw new SandboxCapabilityCheckStaleError(input.connection.provider);
  }
}
