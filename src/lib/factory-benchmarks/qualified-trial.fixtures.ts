import type { QualifiedTrialClaim } from "./qualified-trial-contracts";

export const upstreamModel = "gpt-4.1-2025-04-14";

/** A claimed OpenAI benchmark trial with a minute left to run; `id` keeps each file's IDs apart. */
export function qualifiedTrialClaim(
  id: (slot: number) => string,
  harness: "codex" | "opencode",
  overrides: Partial<QualifiedTrialClaim> = {},
): QualifiedTrialClaim {
  return {
    runnerRevision: "openai-responses-v1",
    identity: {
      trialId: id(1),
      jobId: id(2),
      runId: id(3),
      workspaceId: id(4),
      factoryId: id(5),
      sessionId: id(6),
      actorUserId: id(7),
      attemptCount: 1,
    },
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    taskRevisionId: id(8),
    policyRevisionId: id(9),
    policyDigest: "a".repeat(64),
    workerRuntime: "workerd",
    sandboxConnectionRevision: id(10),
    inferenceConnectionRevision: id(11),
    candidate: {
      definitionRevisionId: id(12),
      definitionDigest: "b".repeat(64),
      effectiveExecutionDigest: "c".repeat(64),
      qualificationId: id(13),
      harness,
      upstreamModel,
      nativeModel: harness === "codex" ? upstreamModel : `openai/${upstreamModel}`,
      toolchain: {
        image: `vcr.vercel.com/vercel/sandbox/universal@sha256:${"d".repeat(64)}`,
        cliVersion: "1.2.3",
        cliDigest: "e".repeat(64),
      },
    },
    ...overrides,
  };
}
