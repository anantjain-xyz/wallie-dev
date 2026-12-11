import { z } from "zod";

import { benchmarkInferenceReceiptIdentitySchema } from "./inference-identity";
import {
  BENCHMARK_INFERENCE_RUNNER_REVISIONS,
  benchmarkInferenceNativeModel,
  benchmarkInferenceProviderForRunner,
  type BenchmarkInferenceHarness,
} from "./inference-providers";
import { replayCommitSchema, replayDigestSchema } from "./replay-contracts";

/** Live runner revisions; each replays against its own registry provider. */
export const QUALIFIED_BENCHMARK_RUNNERS = BENCHMARK_INFERENCE_RUNNER_REVISIONS;
export const QUALIFIED_PROMPT_RENDERER_VERSION = 1;

const uuid = z.string().uuid();
const worker = z.enum(["node", "workerd"]);
const harness = z.enum(["codex", "opencode"]) satisfies z.ZodType<BenchmarkInferenceHarness>;

export const qualifiedTrialIdentitySchema = z.object({
  trialId: uuid,
  jobId: uuid,
  runId: uuid,
  workspaceId: uuid,
  factoryId: uuid,
  sessionId: uuid,
  actorUserId: uuid,
  attemptCount: z.literal(1),
});

export const qualifiedTrialClaimSchema = z
  .object({
    runnerRevision: z.enum(QUALIFIED_BENCHMARK_RUNNERS),
    identity: qualifiedTrialIdentitySchema,
    deadlineAt: z.string().datetime({ offset: true }),
    taskRevisionId: uuid,
    policyRevisionId: uuid,
    policyDigest: replayDigestSchema,
    workerRuntime: worker,
    sandboxConnectionRevision: uuid,
    inferenceConnectionRevision: uuid,
    candidate: z.object({
      definitionRevisionId: uuid,
      definitionDigest: replayDigestSchema,
      effectiveExecutionDigest: replayDigestSchema,
      qualificationId: uuid,
      harness,
      nativeModel: z.string().min(1).max(200),
      // Checked against the runner provider's model id pattern below.
      upstreamModel: z.string().max(200),
      toolchain: z.object({
        image: z
          .string()
          .max(300)
          .regex(/^vcr\.vercel\.com\/[A-Za-z0-9/_.-]+@sha256:[a-f0-9]{64}$/),
        cliVersion: z
          .string()
          .max(64)
          .regex(/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/),
        cliDigest: replayDigestSchema,
      }),
    }),
  })
  .refine(({ runnerRevision, candidate }) => {
    const provider = benchmarkInferenceProviderForRunner(runnerRevision);
    return (
      provider !== undefined &&
      (provider.harnesses as readonly BenchmarkInferenceHarness[]).includes(candidate.harness) &&
      provider.modelIdPattern.test(candidate.upstreamModel) &&
      candidate.nativeModel ===
        benchmarkInferenceNativeModel(provider, candidate.harness, candidate.upstreamModel)
    );
  });

export type QualifiedTrialClaim = z.infer<typeof qualifiedTrialClaimSchema>;
export type QualifiedTrialIdentity = z.infer<typeof qualifiedTrialIdentitySchema>;

/** The inference provider a parsed claim's runner revision pins. */
export function qualifiedTrialInferenceProvider(
  trial: Pick<QualifiedTrialClaim, "runnerRevision">,
) {
  const provider = benchmarkInferenceProviderForRunner(trial.runnerRevision);
  if (!provider) throw new Error("The captured benchmark runner is unsupported.");
  return provider;
}

export const qualifiedSandboxBindingSchema = z.object({
  signedSandboxId: z.string().min(1).max(256),
});
// The provider's identity policy, not a model pattern, decides whether the
// reported model is accepted: see isAcceptedBenchmarkInferenceReceipt.
export const qualifiedInferenceReceiptSchema = benchmarkInferenceReceiptIdentitySchema.extend({
  inferenceReceiptId: uuid,
});

export const qualifiedTrialResultSchema = z.object({
  input: z.object({
    restorationReceiptSha256: replayDigestSchema,
    inputBundleSha256: replayDigestSchema,
    commitSha: replayCommitSchema,
    treeSha: replayCommitSchema,
    replayPromptSha256: replayDigestSchema,
    rendererRevision: z.literal(QUALIFIED_PROMPT_RENDERER_VERSION),
  }),
  output: z.object({
    artifactMarkdown: z
      .string()
      .min(1)
      .refine((artifact) => Buffer.byteLength(artifact, "utf8") <= 256 * 1024),
    commitSha: replayCommitSchema,
    treeSha: replayCommitSchema,
    validation: z.object({
      version: z.literal(1),
      key: z.literal("qualified-replay-source"),
      status: z.literal("passed"),
      commitSha: replayCommitSchema,
      treeSha: replayCommitSchema,
    }),
    checkpoint: z.object({
      kind: z.literal("bundle"),
      sha256: replayDigestSchema,
      storagePath: z.string().min(1).max(512),
      uploadOperationId: uuid,
    }),
  }),
  inferenceReceiptId: uuid,
});
