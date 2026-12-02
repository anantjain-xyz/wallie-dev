import { z } from "zod";

import {
  resolveFactorySelection,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import {
  workspaceAgentDetailPath,
  workspaceFactoryDefinitionPath,
  workspaceRunsPath,
} from "@/lib/routes";

export const agentIdParam = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export function resolveAgentFactory(
  factories: readonly FactorySelectionOption[],
  requested?: string | string[],
) {
  const unscoped = requested === undefined || requested === "all";
  const selected = resolveFactorySelection(factories, unscoped ? undefined : requested, {
    useFirstVisible: factories.length === 1,
  });
  if (selected.kind === "factory") return selected;
  if (unscoped && factories.length > 0) return { kind: "choose" } as const;
  return { kind: "unavailable" } as const;
}

export function agentListQuery(query: { q?: string | string[]; after?: string | string[] }) {
  const search = typeof query.q === "string" ? query.q.trim().slice(0, 120) : "";
  return {
    q: search && !search.includes("\u0000") ? search : undefined,
    after: agentIdParam.safeParse(query.after).data,
  };
}

export function agentPromptPath(
  workspaceSlug: string,
  agentId: string,
  query: Parameters<typeof workspaceAgentDetailPath>[2],
) {
  return `${workspaceAgentDetailPath(workspaceSlug, agentId, query)}#prompt-revision`;
}

/** The agent page at step 2, where a saved revision is pinned. */
export function agentPutIntoUsePath(
  workspaceSlug: string,
  agentId: string,
  query: Parameters<typeof workspaceAgentDetailPath>[2],
) {
  return `${workspaceAgentDetailPath(workspaceSlug, agentId, query)}#put-into-use`;
}

/** Runtime & Releases at "Agent & skills" with this prompt revision selected. */
export function agentPinPath(workspaceSlug: string, factory: string, promptRevisionId: string) {
  return `${workspaceFactoryDefinitionPath(workspaceSlug, {
    factory,
    implementationAgent: promptRevisionId,
  })}#definition-section-agent`;
}

export function agentRevisionRunsPath(
  workspaceSlug: string,
  factory: string,
  agentId: string,
  agentPromptRevisionId: string,
) {
  return workspaceRunsPath(workspaceSlug, { factory, agentId, agentPromptRevisionId });
}
