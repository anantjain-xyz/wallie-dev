import type { AgentEffort, AgentProvider } from "@/lib/agent-config/contracts";

/** The runtime a stage executes on: the definition agent or a stage override. */
export type FactoryStageAgent = {
  provider: AgentProvider;
  model: string;
  effort: AgentEffort | null;
};

type StageAgentDefinition = {
  agent: Pick<FactoryStageAgent, "provider" | "model"> & { effort?: AgentEffort | null };
  stages?: readonly { id: string; agent?: FactoryStageAgent }[];
};

/**
 * Resolve the provider, model, and effort of one stage. A stage override
 * replaces all three; an absent override, unknown stage, or omitted stage uses
 * the definition agent. Session-wide routed execution is resolved by callers
 * before this and takes precedence over both.
 */
export function resolveStageAgent(
  definition: StageAgentDefinition,
  stageId?: string | null,
): FactoryStageAgent {
  const override = stageId ? definition.stages?.find(({ id }) => id === stageId)?.agent : undefined;
  const { provider, model, effort = null } = override ?? definition.agent;
  return { provider, model, effort };
}

/** Whether any stage declares its own runtime. */
export function hasStageAgentOverrides(definition: Pick<StageAgentDefinition, "stages">) {
  return Boolean(definition.stages?.some(({ agent }) => agent));
}

export type FactoryDefinitionRuntime = Pick<FactoryStageAgent, "provider" | "model"> & {
  /** Stages that run on this runtime. The definition agent may have none. */
  stageIds: string[];
};

/**
 * Every distinct provider/model the definition declares, definition agent
 * first. Capability checks and credentials are scoped to provider and model,
 * so effort does not create a separate runtime.
 */
export function factoryDefinitionRuntimes(
  definition: StageAgentDefinition,
): FactoryDefinitionRuntime[] {
  const runtimes: FactoryDefinitionRuntime[] = [
    { provider: definition.agent.provider, model: definition.agent.model, stageIds: [] },
  ];
  for (const stage of definition.stages ?? []) {
    const { provider, model } = resolveStageAgent(definition, stage.id);
    let runtime = runtimes.find((entry) => entry.provider === provider && entry.model === model);
    if (!runtime) {
      runtime = { provider, model, stageIds: [] };
      runtimes.push(runtime);
    }
    runtime.stageIds.push(stage.id);
  }
  return runtimes;
}

/** The stage that follows `stageId` in definition order, or null after the last stage. */
export function nextFactoryStageId(
  definition: Pick<StageAgentDefinition, "stages">,
  stageId: string,
): string | null {
  const stages = definition.stages ?? [];
  const index = stages.findIndex(({ id }) => id === stageId);
  return index < 0 ? null : (stages[index + 1]?.id ?? null);
}
