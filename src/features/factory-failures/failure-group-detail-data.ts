import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  listLatestFactoryAgentPromptRevisions,
  searchFactoryAgentDirectory,
} from "@/lib/factory-agents/service";
import type { Database } from "@/lib/supabase/database.types";

import type { DiagnosisAgent, DiagnosisAgents } from "./failure-group-review";

type Client = SupabaseClient<Database>;
type Scope = { workspaceId: string; factoryId: string };

const DIAGNOSIS_AGENT_LIMIT = 50;

/**
 * Agents that can diagnose a group: the diagnosis endpoint takes an agent
 * prompt revision, and the agent's newest revision is the one offered. Only
 * the first page of the directory is read, so `truncated` says the list may
 * leave out eligible agents. An error returns `unavailable` rather than
 * failing the page, which has already loaded its run evidence.
 */
export async function loadDiagnosisAgents(client: Client, scope: Scope): Promise<DiagnosisAgents> {
  try {
    const page = await searchFactoryAgentDirectory(client, {
      ...scope,
      limit: DIAGNOSIS_AGENT_LIMIT,
    });
    const latest = await listLatestFactoryAgentPromptRevisions(client, {
      ...scope,
      agentIds: page.agents.map(({ id }) => id),
    });
    const agents: DiagnosisAgent[] = page.agents.flatMap((agent) => {
      const revision = latest.get(agent.id);
      return revision
        ? [
            {
              promptRevisionId: revision.id,
              label: `${agent.name}, prompt revision ${revision.revision_number}`,
              isDefault: agent.is_default,
            },
          ]
        : [];
    });
    return { agents, truncated: Boolean(page.nextAfterId), unavailable: false };
  } catch (error) {
    console.error("Could not read the agents that can diagnose a failure group", error);
    return { agents: [], truncated: false, unavailable: true };
  }
}

/** Revision numbers for the agent prompt revisions the group's runs used. */
export async function loadPromptRevisionNumbers(client: Client, scope: Scope, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const { data, error } = await client
    .from("factory_agent_prompt_revisions")
    .select("id, revision_number")
    .eq("workspace_id", scope.workspaceId)
    .eq("factory_id", scope.factoryId)
    .in("id", [...new Set(ids)]);
  // Labels fall back to "revision unavailable"; an error here shouldn't hide
  // the run evidence that has already loaded.
  if (error) {
    console.error("Could not read agent prompt revision numbers", error);
    return new Map<string, number>();
  }
  return new Map(data.map(({ id, revision_number }) => [id, revision_number]));
}
