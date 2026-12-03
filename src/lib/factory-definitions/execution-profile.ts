import {
  agentProviderSupportsEffort,
  modelMatchesProvider,
  RECOMMENDED_AGENT_CONFIG_DEFAULTS,
  RECOMMENDED_AGENT_EFFORT,
} from "@/lib/agent-config/contracts";
import { unavailableMcpAdapterReason } from "@/lib/factory-mcp/adapter-readiness";

import type { CompiledFactoryDefinition } from "./compiler";
import { resolveStageAgent } from "./stage-agent";

type DefinedAgent = CompiledFactoryDefinition["agent"];
type ExecutionProfileDefinition = Pick<
  CompiledFactoryDefinition,
  "sandboxProvider" | "executionGrant" | "credentialBindingId" | "mcpManifest"
> & {
  agent: Pick<DefinedAgent, "provider" | "model"> &
    Partial<Pick<DefinedAgent, "effort" | "maxTurns">>;
  implementationAgent?: Pick<
    NonNullable<CompiledFactoryDefinition["implementationAgent"]>,
    "agentId"
  >;
  stages?: readonly Pick<CompiledFactoryDefinition["stages"][number], "id" | "agent">[];
};

type CredentialAuthority =
  | { kind: "human"; memberId: string | null }
  | {
      kind: "service";
      grantId: string;
      grantVersion: number;
      bindingId: string | null;
      agentId: string | null;
    };

/**
 * Resolve configured execution semantics before checking any current
 * credentials. With a stage, that stage's runtime override replaces the
 * definition agent's provider, model, and effort; limits stay definition-wide.
 */
export function resolveFactoryExecutionProfile(
  definition: ExecutionProfileDefinition,
  creatorMemberId?: string | null,
  stageId?: string | null,
) {
  const { agent, sandboxProvider, executionGrant, credentialBindingId, implementationAgent } =
    definition;
  const { model, provider, effort } = resolveStageAgent(definition, stageId);
  const credentialAuthority: CredentialAuthority = executionGrant
    ? {
        kind: "service",
        grantId: executionGrant.id,
        grantVersion: executionGrant.version,
        bindingId: credentialBindingId ?? null,
        agentId: implementationAgent?.agentId ?? null,
      }
    : { kind: "human", memberId: creatorMemberId ?? null };
  const mcpUnavailable = definition.mcpManifest?.servers.length
    ? unavailableMcpAdapterReason(provider)
    : undefined;

  return {
    provider,
    model,
    effort: agentProviderSupportsEffort(provider) ? (effort ?? RECOMMENDED_AGENT_EFFORT) : null,
    maxTurns:
      provider === "claude-code"
        ? (agent.maxTurns ?? RECOMMENDED_AGENT_CONFIG_DEFAULTS.max_turns)
        : null,
    sandboxProvider,
    credentialAuthority,
    unavailableReason: modelMatchesProvider(provider, model)
      ? (mcpUnavailable ?? null)
      : "Choose a model supported by the configured agent in Factory Definition.",
  };
}

export type FactoryExecutionProfile = ReturnType<typeof resolveFactoryExecutionProfile>;
