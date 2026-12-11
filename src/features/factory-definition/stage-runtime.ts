import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";
import {
  factoryDefinitionRuntimes,
  type FactoryStageAgent,
} from "@/lib/factory-definitions/stage-agent";

type Stage = SerialFactoryDefinition["stages"][number];
type DiagnosticPath = readonly (string | number)[];

/** Harness and model, as the page names a runtime. */
export function runtimeLabel({ provider, model }: Pick<FactoryStageAgent, "provider" | "model">) {
  return `${AGENT_PROVIDER_LABELS[provider]} · ${model}`;
}

/**
 * Give a stage its own runtime, or return it to the factory default. The
 * default omits the `agent` key; it is never written as null.
 */
export function withStageRuntime(stage: Stage, runtime: FactoryStageAgent | undefined): Stage {
  const next = { ...stage };
  delete next.agent;
  return runtime ? { ...next, agent: runtime } : next;
}

/** A new stage runtime starts as a copy of the factory default. */
export function initialStageRuntime(agent: SerialFactoryDefinition["agent"]): FactoryStageAgent {
  return { provider: agent.provider, model: agent.model, effort: agent.effort };
}

export function stageRuntimeMatchesDefault(
  runtime: FactoryStageAgent,
  agent: SerialFactoryDefinition["agent"],
) {
  return (
    runtime.provider === agent.provider &&
    runtime.model === agent.model &&
    runtime.effort === agent.effort
  );
}

export type StageRuntimeRestriction =
  | {
      kind: "routing";
      /** A per-stage policy: the slugs of the classes that have a rule. */
      perStage?: { ruledSlugs: string[] };
    }
  | { kind: "harness"; provider: AgentProvider; reasons: string[] };

/**
 * Presence checks that explain the compiler's stage runtime rules before
 * validation. The compiler stays the authority on what is accepted.
 */
export function stageRuntimeRestriction(
  definition: Pick<
    SerialFactoryDefinition,
    "agent" | "modelRouting" | "credentialBindingId" | "executionGrant" | "mcpBindings"
  >,
): StageRuntimeRestriction | null {
  if (definition.modelRouting) {
    const { version, taskClasses = [], rules = [] } = definition.modelRouting;
    if (version !== 2) return { kind: "routing" };
    const ruled = new Set(rules.map(({ taskClassId }) => taskClassId));
    return {
      kind: "routing",
      perStage: {
        ruledSlugs: taskClasses.filter(({ id }) => ruled.has(id)).map(({ slug }) => slug),
      },
    };
  }
  const reasons = [
    definition.credentialBindingId ? "a service credential" : null,
    definition.executionGrant ? "an execution grant" : null,
    definition.mcpBindings?.length ? "tool bindings" : null,
  ].filter((reason): reason is string => Boolean(reason));
  return reasons.length ? { kind: "harness", provider: definition.agent.provider, reasons } : null;
}

/** `stageSlug` names the stage whose runtime is being chosen. */
export function stageRuntimeRestrictionText(
  restriction: StageRuntimeRestriction,
  stageSlug?: string,
) {
  if (restriction.kind === "routing") {
    if (!restriction.perStage || !stageSlug) {
      return "Stage runtimes can’t be combined with model routing. Remove the routing policy to choose a runtime for this stage.";
    }
    return restriction.perStage.ruledSlugs.includes(stageSlug)
      ? `Stage runtimes can’t be combined with model routing. This stage is routed by the rule for class ${stageSlug}. Remove the routing policy to choose a fixed runtime instead.`
      : `Stage runtimes can’t be combined with model routing. No rule routes this stage (class ${stageSlug}), so it runs unrouted on the factory default. Remove the routing policy to choose a fixed runtime instead.`;
  }
  const { reasons } = restriction;
  const uses =
    reasons.length === 1
      ? reasons[0]
      : `${reasons.slice(0, -1).join(", ")} and ${reasons[reasons.length - 1]}`;
  return `This factory uses ${uses}, so this stage must use ${AGENT_PROVIDER_LABELS[restriction.provider]}. You can choose a different model.`;
}

export type StageRuntimeErrors = Partial<
  Record<"runtime" | "provider" | "model" | "effort", string>
>;

/**
 * Compiler diagnostics for one runtime, keyed by the control they belong to.
 * `base` is `["agent"]` for the factory default or `["stages", i, "agent"]`
 * for a stage; a diagnostic on the base path itself belongs to the choice.
 */
export function runtimeErrors(
  diagnostics: readonly { path: DiagnosticPath; message: string }[],
  base: DiagnosticPath,
): StageRuntimeErrors {
  const errors: StageRuntimeErrors = {};
  for (const { path, message } of diagnostics) {
    if (!base.every((part, index) => path[index] === part)) continue;
    const child = path[base.length];
    const control =
      path.length === base.length
        ? "runtime"
        : child === "provider" || child === "model" || child === "effort"
          ? child
          : null;
    if (!control) continue;
    errors[control] = errors[control] ? `${errors[control]} ${message}` : message;
  }
  return errors;
}

export type CapabilityRuntimeRow = {
  key: string;
  provider: AgentProvider;
  model: string;
  label: string;
  /** Which stages run on it, in plain words. */
  usage: string;
};

/**
 * One capability check row per distinct runtime the saved definition
 * declares, factory default first.
 */
export function capabilityRuntimeRows(definition: {
  agent: Pick<FactoryStageAgent, "provider" | "model">;
  stages: readonly { id: string; name: string; agent?: FactoryStageAgent }[];
}): CapabilityRuntimeRow[] {
  return factoryDefinitionRuntimes(definition).map(({ provider, model, stageIds }, index) => {
    const stages = stageRuntimeNames(definition.stages, stageIds) || null;
    return {
      key: `${provider}:${model}`,
      provider,
      model,
      label: runtimeLabel({ provider, model }),
      usage:
        index === 0
          ? stages
            ? `Factory default · ${stages}`
            : "Factory default · no stages use it"
          : (stages ?? ""),
    };
  });
}

export function stageRuntimeNames(
  stages: readonly { id: string; name: string }[],
  stageIds: readonly string[],
) {
  return stageIds
    .map((id) => stages.find((stage) => stage.id === id)?.name ?? "Stage unavailable")
    .join(", ");
}
