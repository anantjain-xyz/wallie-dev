import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";

const topFields = {
  pipeline: "Pipeline",
  pipelineName: "Pipeline name",
  implementationAgent: "Implementation agent prompt revision",
  executionPolicy: "Execution policy revision",
  deliveryPolicy: "Delivery policy revision",
  executionGrant: "Execution grant",
  skills: "Skill revisions",
  scorerRevisionIds: "Scorer revisions",
  sandboxProvider: "Sandbox provider",
  operatingRulesMd: "Operating rules",
  stages: "Pipeline stages",
  modelRouting: "Model routing",
} as const;

const stageFields = {
  name: "Stage name",
  slug: "Stage slug",
  description: "Description",
  promptTemplateMd: "Stage prompt",
  anyoneCanApprove: "Approval policy",
  approverMemberIds: "Approvers",
} as const;

const agentFields = {
  provider: "Agent provider",
  model: "Model",
  effort: "Reasoning effort",
  concurrencyLimit: "Concurrency limit",
  stallTimeoutMs: "Stall timeout",
  maxRetries: "Maximum retries",
  maxTurns: "Maximum turns",
} as const;

const stageAgentFields = {
  provider: "Agent provider",
  model: "Model",
  effort: "Reasoning effort",
} as const;

const toolFields = {
  toolRevisionId: "Tool revision",
  operations: "Allowed operations",
  secretBindingId: "MCP secret binding",
} as const;

function hasKey<T extends object>(object: T, key: unknown): key is keyof T {
  return typeof key === "string" && Object.hasOwn(object, key);
}

/** The slug control of a routing task class, by its position in the policy. */
export function modelRoutingClassSlugFieldId(index: number) {
  return `definition-field-modelRouting-taskClasses-${index}-slug`;
}

export function validationField(
  path: readonly (string | number)[],
  source?: SerialFactoryDefinition,
) {
  const [field, index, child, grandchild] = path;
  if (!source) return { label: "Definition JSON", id: "definition-json" };
  if (
    field === "stages" &&
    typeof index === "number" &&
    child === "agent" &&
    source.stages[index]
  ) {
    const stage = source.stages[index];
    const stageLabel = stage.name.trim() || `Stage ${index + 1}`;
    const control = hasKey(stageAgentFields, grandchild) ? grandchild : undefined;
    // The runtime controls exist only while the stage has its own runtime.
    const fallback = `definition-field-stages-${index}-agent${stage.agent ? "" : "-default"}`;
    return control && stage.agent
      ? {
          label: `${stageLabel} · ${stageAgentFields[control]}`,
          id: `definition-field-stages-${index}-agent-${control}`,
          fallback,
        }
      : { label: `${stageLabel} · Runtime`, id: fallback };
  }
  if (
    field === "stages" &&
    typeof index === "number" &&
    hasKey(stageFields, child) &&
    source.stages[index]
  ) {
    const stage = source.stages[index];
    return {
      label: `${stage.name.trim() || `Stage ${index + 1}`} · ${stageFields[child]}`,
      id: `definition-field-stages-${index}-${child === "approverMemberIds" && stage.anyoneCanApprove ? "anyoneCanApprove" : child}`,
    };
  }
  if (field === "agent" && hasKey(agentFields, index)) {
    return { label: agentFields[index], id: `definition-field-agent-${index}` };
  }
  if (field === "mcpBindings" && typeof index === "number" && hasKey(toolFields, child)) {
    return {
      label: `Tool binding ${index + 1} · ${toolFields[child]}`,
      id: `definition-field-mcpBindings-${index}-${child}`,
      fallback: "definition-field-mcpBindings",
    };
  }
  if (
    field === "modelRouting" &&
    index === "taskClasses" &&
    typeof child === "number" &&
    grandchild === "slug" &&
    source.modelRouting?.taskClasses[child]
  ) {
    const policy = source.modelRouting;
    const name = policy.taskClasses[child].name.trim() || `Task class ${child + 1}`;
    return {
      label: `${name} · ${policy.version === 2 ? "Stage routed by this class" : "Task class slug"}`,
      id: modelRoutingClassSlugFieldId(child),
      fallback: "definition-field-modelRouting",
    };
  }
  if (field === "contextDocuments")
    return { label: "External context documents", id: "definition-context-documents" };
  if (
    field === "repository" ||
    field === "writableRepositories" ||
    field === "readContextRepositories"
  ) {
    return { label: "Repositories", id: "definition-field-repositories" };
  }
  if (field === "tools" || field === "mcpBindings")
    return { label: "Tool bindings", id: "definition-field-mcpBindings" };
  if (field === "credentialBindingId")
    return { label: "Service credentials", id: "definition-field-executionGrant" };
  if (hasKey(topFields, field)) return { label: topFields[field], id: `definition-field-${field}` };
  return { label: "Working definition", id: "definition-edit-controls" };
}
