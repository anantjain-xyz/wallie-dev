import type { TrustedPromptSource } from "../src/lib/pipeline/prompt-safety";
import type { TrustedPromptConfig, TrustedPromptSourceRule } from "./verify-trusted-prompts";

// Which modules may mint each trusted prompt source with trustedPromptValue(),
// and which non-literal expressions they may mark as trusted. Checked by
// `pnpm check:trusted-prompts`; unused entries fail as stale.
//
// Trusted text is control text written by Wallie or by a factory manager
// through reviewed configuration (stage templates, operating rules, agent
// prompts, manually authored skills). Session, Linear, repository, CI,
// reviewer, and agent-produced data must use untrustedPromptValue() instead.
// Add a module or expression here only after confirming that every value it
// can carry is Wallie-controlled or manager-configured.

const PROCESSOR = "src/lib/pipeline/processor.ts";
const PROMPT_TEMPLATES = "src/lib/prompt-templates/index.ts";
const QUALIFIED_PROMPT = "src/lib/factory-benchmarks/qualified-prompt.ts";
const CANDIDATE_SMOKE = "src/lib/factory-definitions/candidate-smoke-execution.ts";
const EXACT_REVIEW = "src/lib/factory-workflows/exact-review-runtime.ts";

const MANAGER_DEFINITION =
  "Factory-manager-authored definition field (manager-only RLS on pipeline/definition edits, pinned in an immutable definition revision); stage configuration is trusted control text by design.";
const CANDIDATE_SMOKE_REASON =
  "Draft definition field rendered only for the synthetic candidate smoke; the prompt is never sent to an agent or model.";
const AGENT_PROMPT_REVISION =
  "Factory-manager-authored agent prompt revision, digest-checked against its stored revision before use.";
const VALIDATED_REPAIR_CONTEXT =
  "Validated by ciRepairInstructions/reviewCommentRepairInstructions before interpolation (hex SHA, safe integers, t<N> thread keys, /tmp path pattern).";

const sources: Partial<Record<TrustedPromptSource, TrustedPromptSourceRule>> = {
  "agent.prompt": {
    modules: [
      QUALIFIED_PROMPT,
      CANDIDATE_SMOKE,
      "src/lib/factory-workflows/exact-review-runtime.ts",
      "src/lib/factory-workflows/foreman-runtime.ts",
      PROCESSOR,
      "src/lib/prompt-templates/index.typecheck.ts",
    ],
    trustedExpressions: [
      { expression: "agent.promptMd", module: QUALIFIED_PROMPT, reason: AGENT_PROMPT_REVISION },
      {
        expression: "bundle.implementationAgent.promptMd",
        module: CANDIDATE_SMOKE,
        reason: CANDIDATE_SMOKE_REASON,
      },
      {
        expression: "profile.data.promptMd",
        module: "src/lib/factory-workflows/exact-review-runtime.ts",
        reason: AGENT_PROMPT_REVISION,
      },
      {
        expression: "prompt.text",
        module: "src/lib/factory-workflows/foreman-runtime.ts",
        reason: `${AGENT_PROMPT_REVISION} The permit's sha256 is re-verified just above the call.`,
      },
      { expression: "agentPrompt.promptMd", module: PROCESSOR, reason: AGENT_PROMPT_REVISION },
    ],
  },
  "pipeline.operatingRules": {
    modules: [
      QUALIFIED_PROMPT,
      CANDIDATE_SMOKE,
      PROCESSOR,
      "src/lib/prompt-templates/index.typecheck.ts",
    ],
    trustedExpressions: [
      {
        expression: "definition.operatingRulesMd",
        module: QUALIFIED_PROMPT,
        reason: MANAGER_DEFINITION,
      },
      {
        expression: "bundle.operatingRulesMd",
        module: CANDIDATE_SMOKE,
        reason: CANDIDATE_SMOKE_REASON,
      },
      { expression: "operatingRulesMd", module: PROCESSOR, reason: MANAGER_DEFINITION },
    ],
  },
  "run.validationPlanInstructions": {
    modules: [PROCESSOR],
    trustedExpressions: [
      {
        expression:
          "validationPlanInstructions(runId, handoff && validationCommandRunwayMs(handoff.validationDeadlineMs, handoff.agentDeadlineMs))",
        module: PROCESSOR,
        reason:
          "Wallie-authored plan guidance; interpolates only the run's plan path and an integer second count.",
      },
      {
        expression: 'policyEvidenceKeys.join(", ")',
        module: PROCESSOR,
        reason:
          "Required evidence keys from the manager-configured delivery policy, filtered to an identifier pattern just before use.",
      },
      {
        expression: 'reviewRepair.requiredEvidence.join(", ")',
        module: PROCESSOR,
        reason:
          "Required evidence keys copied from the delivery policy into the workflow join manifest; zod-validated identifiers (max 200 chars, no whitespace).",
      },
    ],
  },
  "session.attachmentInstructions": { modules: [PROCESSOR] },
  "skill.approvedInstructions": {
    modules: ["src/lib/factory-skills/runtime.ts"],
    trustedExpressions: [
      {
        expression: "revision.content_md",
        module: "src/lib/factory-skills/runtime.ts",
        reason:
          "Only for wallie_builtin and manually authored (factory-manager) skill revisions after a sha256 integrity check; repository-sourced revisions use untrustedPromptValue().",
      },
    ],
  },
  "stage.promptTemplate": {
    modules: [
      QUALIFIED_PROMPT,
      CANDIDATE_SMOKE,
      PROCESSOR,
      "src/lib/prompt-templates/index.typecheck.ts",
    ],
    trustedExpressions: [
      {
        expression: "stage.promptTemplateMd",
        module: QUALIFIED_PROMPT,
        reason: MANAGER_DEFINITION,
      },
      {
        expression: "stage.promptTemplateMd",
        module: CANDIDATE_SMOKE,
        reason: CANDIDATE_SMOKE_REASON,
      },
      { expression: "stage.promptTemplateMd", module: PROCESSOR, reason: MANAGER_DEFINITION },
    ],
  },
  "stage.slug": {
    modules: [
      QUALIFIED_PROMPT,
      CANDIDATE_SMOKE,
      PROCESSOR,
      "src/lib/prompt-templates/index.typecheck.ts",
    ],
    trustedExpressions: [
      { expression: "stage.slug", module: QUALIFIED_PROMPT, reason: MANAGER_DEFINITION },
      { expression: "stage.slug", module: CANDIDATE_SMOKE, reason: CANDIDATE_SMOKE_REASON },
      { expression: "stage.slug", module: PROCESSOR, reason: MANAGER_DEFINITION },
    ],
  },
  "wallie.artifactEvidencePolicy": { modules: [PROMPT_TEMPLATES] },
  "wallie.benchmarkReplayInstructions": { modules: [QUALIFIED_PROMPT] },
  "wallie.botBriefInstructions": { modules: ["src/lib/bots/brief.ts"] },
  "wallie.botInstructions": { modules: ["src/lib/bots/prompt.ts"] },
  "wallie.botSummaryInstructions": { modules: ["src/lib/bots/summary.ts"] },
  "wallie.buildGitPublicationPolicy": { modules: [PROMPT_TEMPLATES] },
  "wallie.ciRepairInstructions": {
    modules: [PROMPT_TEMPLATES],
    trustedExpressions: [
      { expression: "input.headSha", module: PROMPT_TEMPLATES, reason: VALIDATED_REPAIR_CONTEXT },
      {
        expression: "input.repairNumber",
        module: PROMPT_TEMPLATES,
        reason: VALIDATED_REPAIR_CONTEXT,
      },
      {
        expression: "input.repairLimit",
        module: PROMPT_TEMPLATES,
        reason: VALIDATED_REPAIR_CONTEXT,
      },
    ],
  },
  "wallie.evaluationJudgeInstructions": { modules: ["src/lib/factory-evaluations/judge.ts"] },
  "wallie.exactReviewInstructions": { modules: [EXACT_REVIEW] },
  "wallie.externalContextInstructions": { modules: [PROMPT_TEMPLATES] },
  "wallie.factoryMemoryInstructions": { modules: [PROMPT_TEMPLATES] },
  "wallie.factoryMemoryProposalPolicy": {
    modules: ["src/lib/factory-memory/proposal.ts"],
    trustedExpressions: [
      {
        expression: "factoryMemoryProposalPath(runId)",
        module: "src/lib/factory-memory/proposal.ts",
        reason: "Wallie-built /tmp path; the run id is checked against [a-zA-Z0-9-]+.",
      },
    ],
  },
  "wallie.failureDiagnosisInstructions": { modules: ["src/lib/factory-diagnosis/inference.ts"] },
  "wallie.foremanInstructions": { modules: ["src/lib/factory-workflows/foreman-runtime.ts"] },
  "wallie.frozenConversationInstructions": { modules: [PROMPT_TEMPLATES] },
  "wallie.readContextInstructions": { modules: [PROMPT_TEMPLATES] },
  "wallie.retryCheckpointInstructions": {
    modules: [PROCESSOR],
    trustedExpressions: [
      {
        expression: "new Date(checkpointAt).toISOString()",
        module: PROCESSOR,
        reason: "Wallie-computed checkpoint deadline formatted as an ISO timestamp.",
      },
    ],
  },
  "wallie.retryFailureInstructions": { modules: [PROMPT_TEMPLATES] },
  "wallie.reviewCommentRepairInstructions": {
    modules: [PROMPT_TEMPLATES],
    trustedExpressions: [
      { expression: "input.headSha", module: PROMPT_TEMPLATES, reason: VALIDATED_REPAIR_CONTEXT },
      {
        expression: "input.repairNumber",
        module: PROMPT_TEMPLATES,
        reason: VALIDATED_REPAIR_CONTEXT,
      },
      {
        expression: "input.repairLimit",
        module: PROMPT_TEMPLATES,
        reason: VALIDATED_REPAIR_CONTEXT,
      },
      { expression: 'keys.join(", ")', module: PROMPT_TEMPLATES, reason: VALIDATED_REPAIR_CONTEXT },
      {
        expression: "input.dispositionsPath",
        module: PROMPT_TEMPLATES,
        reason: VALIDATED_REPAIR_CONTEXT,
      },
    ],
  },
  "wallie.specificationStagePolicy": {
    modules: ["src/lib/factory-workflows/triage-stage.ts", PROMPT_TEMPLATES],
  },
  "wallie.titleInstructions": { modules: ["src/lib/sessions/generate-title.ts"] },
  "workflow.repairInstructions": { modules: [PROCESSOR] },
  "workflow.reviewRuleIds": {
    modules: [EXACT_REVIEW],
    trustedExpressions: [
      {
        expression: "JSON.stringify(permit.ruleIds)",
        module: EXACT_REVIEW,
        reason: `${MANAGER_DEFINITION} The review node's declared rule IDs reach the permit from the pinned workflow digest and are re-validated as 1-32 lowercase identifiers (/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/, max 96 chars) by the compiler, the dispatch RPC, and the permit schema.`,
      },
    ],
  },
};

export const trustedPromptSourceConfig = {
  additionalProgramRoots: ["cloudflare"],
  promptSafetyModule: "src/lib/pipeline/prompt-safety.ts",
  sourceRoots: ["src", "cloudflare"],
  sources,
} satisfies TrustedPromptConfig;
