import type { BenchmarkTrialEvidence } from "./trial-evidence-contracts";

export const uuid = (value: number) => "62200000-0000-4000-8000-" + String(value).padStart(12, "0");
export const sha = "a".repeat(40);
export const tree = "b".repeat(40);
export const digest = "c".repeat(64);

/** A finished trial with one available output, before any diff or score is added. */
export function trialEvidence(): BenchmarkTrialEvidence {
  const noMedia = {
    availability: "unavailable" as const,
    owner: null,
    mediaPlanMatched: false,
    transcriptExpiredAt: null,
  };
  return {
    workspaceId: uuid(1),
    factoryId: uuid(2),
    experimentId: uuid(3),
    suite: { id: uuid(4), revisionId: uuid(5), revisionNumber: 1, name: "Fixture suite" },
    trial: {
      id: uuid(6),
      repetition: 1,
      seed: 0,
      timeoutMs: 60_000,
      eligibility: "eligible",
      eligibilityReason: null,
      status: "succeeded",
      reason: null,
      admitted: true,
      started: true,
    },
    task: {
      id: uuid(7),
      revisionId: uuid(8),
      revisionNumber: 1,
      name: "Fixture task",
      acceptanceCriteria: "Keep the exact fixture.",
      acceptanceTruncated: false,
      tags: [],
    },
    candidate: {
      key: digest,
      position: 1,
      definitionRevisionId: uuid(9),
      definitionDigest: digest,
      harness: "codex",
      model: "fixture",
      workerRuntime: "workerd",
      sandboxProvider: "vercel",
    },
    frozenInputs: {
      policyRevisionId: uuid(10),
      policyDigest: digest,
      checkoutSha: sha,
      inputSha: sha,
      sourceDefinitionRevisionId: null,
      sourceDefinitionDigest: null,
      contextManifestSha256: null,
    },
    source: noMedia,
    output: {
      ...noMedia,
      availability: "available",
      owner: {
        sessionId: uuid(13),
        runId: uuid(14),
        jobId: uuid(15),
        attemptCount: 1,
        runStatus: "success",
        commitSha: sha,
        treeSha: tree,
      },
      mediaPlanMatched: true,
      inputCommitSha: sha,
      inputTreeSha: tree,
      resultDigest: digest,
      validation: null,
    },
    diff: { availability: "unavailable", patch: null, sha256: null },
    scores: [],
  };
}

export const trialScore: BenchmarkTrialEvidence["scores"][number] = {
  scorerRevisionId: uuid(17),
  scorerId: uuid(18),
  name: "Fixture scorer",
  revisionNumber: 1,
  status: "pass",
  reason: null,
  score: { kind: "boolean", value: true },
  explanation: "The evidence supports the score.",
  evidenceAvailability: "available",
  evidenceLocations: [{ kind: "artifact", location: { kind: "lines", startLine: 2, endLine: 2 } }],
};
