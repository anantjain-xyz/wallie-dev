import "server-only";

import { isDeepStrictEqual } from "node:util";

import { FactorySemanticDiffComparison } from "@/features/factory-definition/semantic-diff";
import type {
  FactoryDiffValue,
  FactoryFieldDifference,
} from "@/lib/factory-definitions/semantic-diff";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import { factoryProposalUuidSchema } from "@/lib/factory-proposals/contracts";
import type { ImprovementWorkbench } from "@/lib/factory-proposals/workbench";
import {
  modelRoutingPolicySchema,
  type ModelRoutingConfiguration,
  type ModelRoutingPolicy,
} from "@/lib/model-routing/contracts";

import type { loadImprovementScope } from "./improvement-scope";

const promptField = "Agent prompt revision";
const skillField = "Skills";
const scorerField = "Scorers";
const routingField = "Model routing policy";
const stageField = "Previous stage references";
const exactFields = new Set([promptField, skillField, scorerField, routingField, stageField]);
const savedDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function readIds(value: FactoryDiffValue) {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((entry) => {
    const parsed = factoryProposalUuidSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

function routingPolicy(value: FactoryDiffValue) {
  if (typeof value !== "string") return null;
  try {
    return modelRoutingPolicySchema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

function routingConstraintsLabel({
  qualityFloorBps,
  minResolvedTrials,
  maxMeanCostUsd,
  maxLatencyMs,
  minConfidenceBps,
}: ModelRoutingPolicy["rules"][number]["constraints"]) {
  return [
    `quality ≥ ${qualityFloorBps / 100}%`,
    `trials ≥ ${minResolvedTrials}`,
    maxMeanCostUsd === null ? null : `mean cost ≤ $${maxMeanCostUsd}`,
    maxLatencyMs === null ? null : `p95 latency ≤ ${maxLatencyMs} ms`,
    minConfidenceBps === null ? null : `confidence ≥ ${minConfidenceBps / 100}%`,
  ]
    .filter(Boolean)
    .join(", ");
}

function distinctLabels(ids: readonly string[], labelFor: (id: string) => string) {
  const uniqueIds = [...new Set(ids)];
  const baseLabels = new Map(uniqueIds.map((id) => [id, labelFor(id)]));
  const counts = new Map<string, number>();
  for (const label of baseLabels.values()) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return new Map(
    uniqueIds.map((id) => {
      const label = baseLabels.get(id) ?? "";
      if ((counts.get(label) ?? 0) <= 1) return [id, label] as const;
      const index = (seen.get(label) ?? 0) + 1;
      seen.set(label, index);
      return [id, `${label} (#${index})`] as const;
    }),
  );
}

export async function ImprovementDiff({
  proposal,
  scope,
}: {
  proposal: Pick<
    Extract<ImprovementWorkbench["proposal"], { status: "compiled" }>,
    "base" | "baseCurrent" | "candidate" | "diff"
  >;
  scope: Pick<
    NonNullable<Awaited<ReturnType<typeof loadImprovementScope>>>,
    "supabase" | "workspaceId" | "factoryId"
  >;
}) {
  const { supabase, workspaceId, factoryId } = scope;
  const diff = proposal.diff;
  const comparisonLabels = {
    beforeLabel: proposal.baseCurrent ? "Active configuration" : "Recorded base",
    afterLabel: "Proposed configuration",
  };
  const exact = {
    fields: diff.fields.filter(({ label }) => exactFields.has(label)),
    stages: diff.stages.flatMap((stage) => {
      const fields = stage.fields.filter(({ label }) => exactFields.has(label));
      return fields.length ? [{ ...stage, fields }] : [];
    }),
  };
  const fieldIds = (label: string) => {
    const field = exact.fields.find((entry) => entry.label === label);
    return field ? [...new Set([...readIds(field.before), ...readIds(field.after)])] : [];
  };
  const promptIds = fieldIds(promptField);
  const skillIds = fieldIds(skillField);
  const fieldScorerIds = fieldIds(scorerField);

  const routingChange = exact.fields.find(({ label }) => label === routingField);
  const beforePolicy = routingPolicy(routingChange?.before ?? null);
  const afterPolicy = routingPolicy(routingChange?.after ?? null);
  const priorRules = new Map(beforePolicy?.rules.map((rule) => [rule.id, rule]));
  const nextRules = new Map(afterPolicy?.rules.map((rule) => [rule.id, rule]));
  const changedRules = new Set(
    [...priorRules.keys(), ...nextRules.keys()].filter(
      (id) => !isDeepStrictEqual(priorRules.get(id), nextRules.get(id)),
    ),
  );
  const priorTaskClasses = new Map(
    beforePolicy?.taskClasses.map((taskClass) => [taskClass.id, taskClass]),
  );
  const nextTaskClasses = new Map(
    afterPolicy?.taskClasses.map((taskClass) => [taskClass.id, taskClass]),
  );
  const changedTaskClasses = new Set(
    [...priorTaskClasses.keys(), ...nextTaskClasses.keys()].filter(
      (id) => !isDeepStrictEqual(priorTaskClasses.get(id), nextTaskClasses.get(id)),
    ),
  );
  const onUnmatchedChanged = !isDeepStrictEqual(
    beforePolicy?.onUnmatched,
    afterPolicy?.onUnmatched,
  );
  const targets = [
    ...[...priorRules.values(), ...nextRules.values()]
      .filter(({ id }) => changedRules.has(id))
      .flatMap(({ configuration, onUnavailable }) =>
        onUnavailable.kind === "fallback"
          ? [configuration, onUnavailable.configuration]
          : [configuration],
      ),
    ...(onUnmatchedChanged
      ? [beforePolicy?.onUnmatched, afterPolicy?.onUnmatched].flatMap((entry) =>
          entry?.kind === "fallback" ? [entry.configuration] : [],
        )
      : []),
  ];
  const routingAgentIds = [...new Set(targets.map(({ agentId }) => agentId))];
  const routingDefinitionIds = [
    ...new Set(targets.map(({ definitionRevisionId }) => definitionRevisionId)),
  ];
  const routingExperimentIds = [...new Set(targets.map(({ experimentId }) => experimentId))];
  const routingQualificationIds = [
    ...new Set(targets.map(({ qualificationId }) => qualificationId)),
  ];
  const routingScorerIds = [
    ...new Set(
      targets.flatMap(({ scorerRevisionId }) => (scorerRevisionId ? [scorerRevisionId] : [])),
    ),
  ];
  const scorerIds = [...new Set([...fieldScorerIds, ...routingScorerIds])];
  const definitionIds = [
    ...new Set([
      ...routingDefinitionIds,
      ...(exact.stages.length ? [proposal.base.revisionId] : []),
    ]),
  ];

  const [prompts, skills, scorers, agents, definitions, experiments, qualifications] =
    await Promise.all([
      promptIds.length
        ? supabase
            .from("factory_agent_prompt_revisions")
            .select("id, revision_number, factory_agents!inner(name)")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factoryId)
            .in("id", promptIds)
        : null,
      skillIds.length
        ? supabase
            .from("factory_skill_revisions")
            .select("id, revision_number, factory_skills!inner(name)")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factoryId)
            .in("id", skillIds)
        : null,
      scorerIds.length
        ? supabase
            .from("factory_scorer_revisions")
            .select("id, revision_number, factory_scorers!inner(name)")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factoryId)
            .in("id", scorerIds)
        : null,
      routingAgentIds.length
        ? supabase
            .from("factory_agents")
            .select("id, name")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factoryId)
            .in("id", routingAgentIds)
        : null,
      definitionIds.length
        ? supabase
            .from("factory_definition_revisions")
            .select("id, definition_json, canonical_digest, created_at")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factoryId)
            .in("id", definitionIds)
        : null,
      routingExperimentIds.length
        ? supabase
            .from("factory_benchmark_experiments")
            .select("id, created_at, factory_benchmark_suite_revisions(name, revision_number)")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factoryId)
            .in("id", routingExperimentIds)
        : null,
      routingQualificationIds.length
        ? supabase
            .from("sandbox_capability_checks")
            .select("id, checked_at")
            .eq("workspace_id", workspaceId)
            .in("id", routingQualificationIds)
        : null,
    ]);
  const names = new Map([
    ...(prompts?.data ?? []).map(
      (row) => [row.id, `${row.factory_agents.name} · Prompt v${row.revision_number}`] as const,
    ),
    ...(skills?.data ?? []).map(
      (row) => [row.id, `${row.factory_skills.name} · Revision ${row.revision_number}`] as const,
    ),
    ...(scorers?.data ?? []).map(
      (row) => [row.id, `${row.factory_scorers.name} · Revision ${row.revision_number}`] as const,
    ),
  ]);
  const agentNames = new Map(agents?.data?.map((row) => [row.id, row.name]));
  const definitionsById = new Map(definitions?.data?.map((row) => [row.id, row]));
  const experimentsById = new Map(experiments?.data?.map((row) => [row.id, row]));
  const qualificationsById = new Map(qualifications?.data?.map((row) => [row.id, row]));
  const routingAgentLabels = distinctLabels(
    routingAgentIds,
    (id) => agentNames.get(id) ?? "Agent name unavailable",
  );
  const routingDefinitionLabels = distinctLabels(routingDefinitionIds, (id) => {
    const target = definitionsById.get(id);
    return target
      ? `Definition revision saved ${savedDate.format(new Date(target.created_at))} UTC`
      : "Definition revision unavailable";
  });
  const routingExperimentLabels = distinctLabels(routingExperimentIds, (id) => {
    const experiment = experimentsById.get(id);
    if (!experiment) return "Benchmark unavailable";
    const suite = experiment.factory_benchmark_suite_revisions;
    const timestamp = `${savedDate.format(new Date(experiment.created_at))} UTC`;
    return suite
      ? `Benchmark: ${suite.name} v${suite.revision_number} (${timestamp})`
      : `Benchmark run ${timestamp}`;
  });
  const routingQualificationLabels = distinctLabels(routingQualificationIds, (id) => {
    const check = qualificationsById.get(id);
    return check
      ? `Qualification checked ${savedDate.format(new Date(check.checked_at))} UTC`
      : "Qualification unavailable";
  });
  const routingScorerLabels = distinctLabels(
    routingScorerIds,
    (id) => names.get(id) ?? "Scorer unavailable",
  );
  const stageNames = (json: string | undefined, digest: string) => {
    const definition = json ? readVerifiedFactoryDefinition(json, digest) : null;
    return new Map(definition?.stages.map(({ id, name, slug }) => [id, `${name} (${slug})`]));
  };
  const beforeStages = stageNames(
    definitionsById.get(proposal.base.revisionId)?.definition_json,
    proposal.base.digest,
  );
  const afterStages = stageNames(proposal.candidate.definitionJson, proposal.candidate.digest);

  function namedValue(value: FactoryDiffValue, lookup: Map<string, string>, fallback: string) {
    const label = (id: string) => lookup.get(id) ?? fallback;
    if (typeof value === "string") return label(value);
    return Array.isArray(value) ? [...new Set(value.map(label))] : value;
  }

  function routingTargetLabel(configuration: ModelRoutingConfiguration) {
    return [
      configuration.modelKey,
      configuration.harness,
      configuration.workerRuntime === "node" ? "Node.js" : "Cloudflare Workers",
      routingAgentLabels.get(configuration.agentId) ?? "Agent name unavailable",
      routingDefinitionLabels.get(configuration.definitionRevisionId) ??
        "Definition revision unavailable",
      routingExperimentLabels.get(configuration.experimentId) ?? "Benchmark unavailable",
      routingQualificationLabels.get(configuration.qualificationId) ?? "Qualification unavailable",
      ...(configuration.scorerRevisionId
        ? [
            `Scorer: ${routingScorerLabels.get(configuration.scorerRevisionId) ?? "Scorer unavailable"}`,
          ]
        : []),
    ].join(" · ");
  }

  function routingLabels(policy: ReturnType<typeof routingPolicy>, value: FactoryDiffValue) {
    if (value === null) return null;
    if (!policy || (!changedRules.size && !changedTaskClasses.size && !onUnmatchedChanged)) {
      return "Routing policy changed.";
    }
    return [
      ...policy.taskClasses
        .filter(({ id }) => changedTaskClasses.has(id))
        .map(({ name, slug }) => `Task class: ${name} · ${slug}`),
      ...policy.rules
        .filter(({ id }) => changedRules.has(id))
        .map(({ taskClassId, configuration, constraints, onUnavailable }) => {
          const taskClass = policy.taskClasses.find(({ id }) => id === taskClassId);
          return [
            taskClass ? `${taskClass.name} (${taskClass.slug})` : "Task class unavailable",
            routingTargetLabel(configuration),
            routingConstraintsLabel(constraints),
            onUnavailable.kind === "fallback"
              ? `Fallback: ${routingTargetLabel(onUnavailable.configuration)}`
              : "Escalate if unavailable",
          ].join(" · ");
        }),
      ...(onUnmatchedChanged
        ? [
            policy.onUnmatched.kind === "fallback"
              ? [
                  `Unmatched tasks: Fallback · ${routingTargetLabel(policy.onUnmatched.configuration)}`,
                  routingConstraintsLabel(policy.onUnmatched.constraints),
                ].join(" · ")
              : "Unmatched tasks: Escalate",
          ]
        : []),
    ];
  }

  function readableField(field: FactoryFieldDifference): FactoryFieldDifference {
    if (field.label === routingField) {
      return {
        label: field.label,
        before: routingLabels(beforePolicy, field.before),
        after: routingLabels(afterPolicy, field.after),
      };
    }
    if (!exactFields.has(field.label)) return field;
    const stage = field.label === stageField;
    const fallback = stage ? "Stage name unavailable" : "Revision unavailable";
    return {
      ...field,
      before: namedValue(field.before, stage ? beforeStages : names, fallback),
      after: namedValue(field.after, stage ? afterStages : names, fallback),
    };
  }

  return (
    <FactorySemanticDiffComparison
      comparison={{
        fields: diff.fields.map(readableField),
        stages: diff.stages.map((stage) => ({
          ...stage,
          fields: stage.fields.map(readableField),
        })),
      }}
      {...comparisonLabels}
    />
  );
}
