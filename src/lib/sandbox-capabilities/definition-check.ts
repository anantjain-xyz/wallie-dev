import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AgentProvider, SandboxProvider } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

import { mapSandboxCapabilityCheckRow, sandboxCapabilityCheckColumns } from "./check-status";
import type { SandboxCapabilityCheckState } from "./contracts";

type DefinitionRuntime = {
  client: SupabaseClient<Database>;
  workspaceId: string;
  repositoryId: string;
  definitionDigest: string;
  agent: { provider: AgentProvider; model: string };
  /** A null revision means the provider is not connected. */
  connection: { provider: SandboxProvider; revision: string | null };
};

/**
 * The check that decides whether a definition may use one runtime: this exact
 * repository, connection revision, agent and model. The definition's own check
 * comes before a workspace check of the same runtime, and a check of anything
 * else is never an answer. `internal.assert_factory_authority` applies the same
 * rule when a definition is published, so change them together.
 */
export async function latestDefinitionRuntimeCheck(input: DefinitionRuntime) {
  return input.connection.revision === null
    ? null
    : await latestCheck(input, input.connection.revision);
}

/**
 * The check to show for a runtime: the deciding one or, without one, the last
 * check of the same runtime on an earlier connection, which reads as stale.
 */
export async function getDefinitionRuntimeCheck(
  input: DefinitionRuntime,
): Promise<SandboxCapabilityCheckState | null> {
  const row = (await latestDefinitionRuntimeCheck(input)) ?? (await latestCheck(input));
  return row && mapSandboxCapabilityCheckRow(row);
}

async function latestCheck(input: DefinitionRuntime, revision?: string) {
  for (const digest of [input.definitionDigest, null]) {
    const query = input.client
      .from("sandbox_capability_checks")
      .select(sandboxCapabilityCheckColumns)
      .eq("workspace_id", input.workspaceId)
      .eq("github_repository_id", input.repositoryId)
      .eq("sandbox_provider", input.connection.provider)
      .eq("agent_provider", input.agent.provider)
      .eq("agent_model", input.agent.model);
    if (revision !== undefined) query.eq("sandbox_connection_revision", revision);
    if (digest === null) query.is("factory_definition_digest", null);
    else query.eq("factory_definition_digest", digest);
    const { data, error } = await query
      .order("checked_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
  }
  return null;
}
