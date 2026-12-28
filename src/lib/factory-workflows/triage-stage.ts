import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { trustedPromptValue, untrustedPromptValue } from "@/lib/pipeline/prompt-safety";
import type { RunContextManifest } from "@/lib/run-context/contracts";
import { escapeSpecificationScopeMarkdown } from "@/lib/sessions/specification-contracts";
import type { Database, Tables } from "@/lib/supabase/database.types";

import {
  eligibleTriageEvidence,
  MAX_TRIAGE_CRITERIA,
  MAX_TRIAGE_CRITERION_LENGTH,
  MAX_TRIAGE_EVIDENCE_REFERENCES,
  MAX_TRIAGE_QUESTION_LENGTH,
  MAX_TRIAGE_REASON_LENGTH,
  MAX_TRIAGE_SCOPE_LENGTH,
  prepareTriageArtifact,
  SAFE_TRIAGE_SCOPE_BYTES,
} from "./triage-scope";

export async function isConfiguredTriageStage(
  admin: SupabaseClient<Database>,
  session: Pick<Tables<"sessions">, "id" | "workspace_id" | "factory_id">,
  stageId: string,
  signal?: AbortSignal,
) {
  const query = admin.rpc("read_factory_workflow_triage_binding", {
    p_session_id: session.id,
    p_workspace_id: session.workspace_id,
    p_factory_id: session.factory_id,
  });
  const { data, error } = await (signal ? query.abortSignal(signal) : query).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  if (data.stage_id !== stageId)
    throw new Error("The run does not match its configured triage stage.");
  return true;
}

export function triageOutputPrompt(manifest: RunContextManifest, canAskClarification: boolean) {
  return {
    instructions: trustedPromptValue(
      "wallie.specificationStagePolicy",
      [
        "Return only a JSON object with version 1 and one decision. Do not wrap the JSON in a code fence.",
        'For a well-scoped request use {"version":1,"decision":{"kind":"scope","scope":"One clear sentence","acceptanceCriteria":["A specific expected result"],"evidenceReferences":["required:session/prompt"]}}.',
        `"scope" has at most ${MAX_TRIAGE_SCOPE_LENGTH} characters. "acceptanceCriteria" has 1–${MAX_TRIAGE_CRITERIA} different criteria of at most ${MAX_TRIAGE_CRITERION_LENGTH} characters each. "evidenceReferences" has 1–${MAX_TRIAGE_EVIDENCE_REFERENCES} different references. Keep the JSON of a scope decision at most ${SAFE_TRIAGE_SCOPE_BYTES} bytes.`,
        canAskClarification
          ? `If essential details are ambiguous, use {"version":1,"decision":{"kind":"clarification","question":"One focused question?"}}. "question" has at most ${MAX_TRIAGE_QUESTION_LENGTH} characters.`
          : "The clarification limit is reached. Do not choose clarification or infer an unauthorized write scope.",
        `If the requested work cannot be scoped using the allowed evidence, use {"version":1,"decision":{"kind":"unsupported","reason":"A concise reason"}}. "reason" has at most ${MAX_TRIAGE_REASON_LENGTH} characters.`,
        "Write every text on one line, without line breaks or other control characters. Wallie discards an answer that breaks a limit or has any other field, and the run fails.",
        "Cite only exact evidence references in the following list. Do not select routes or execution authority.",
      ].join("\n"),
    ),
    evidenceReferences: untrustedPromptValue(
      "specification.evidenceReferences",
      [...eligibleTriageEvidence(manifest)].sort().join("\n"),
    ),
  };
}

export class InvalidTriageOutcomeError extends Error {
  constructor(code: string) {
    super(`The triage role did not produce an eligible outcome (${code}).`);
    this.name = "InvalidTriageOutcomeError";
  }
}

export function renderTriageOutcome(input: {
  finalOutput: string;
  manifest: RunContextManifest;
  canAskClarification: boolean;
}) {
  const outcome = prepareTriageArtifact({
    providerText: input.finalOutput,
    manifest: input.manifest,
    canAskClarification: input.canAskClarification,
  });
  switch (outcome.status) {
    case "scope":
    case "clarification":
      return outcome.artifactMarkdown;
    case "unsupported":
      return `## Scope needs revision\n\n${escapeSpecificationScopeMarkdown(outcome.reason)}`;
    case "blocked":
      return new InvalidTriageOutcomeError(outcome.code);
  }
}
