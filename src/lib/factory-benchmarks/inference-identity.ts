import { z } from "zod";

import type { BenchmarkInferenceModelPinning } from "./inference-providers";
import { responseField } from "./inference-usage";

// Stored as text of at most 200 characters, like the requested model id.
const reportedValue = z.string().min(1).max(200);

/** The model identity one response reported. */
export type BenchmarkInferenceObservedIdentity = {
  model: string;
};

type IdentityPolicy = {
  readonly modelPinning: BenchmarkInferenceModelPinning;
};

/**
 * Read the served model from a response's `model` field. Undefined when the
 * response does not report a usable model.
 */
export function readBenchmarkInferenceObservedIdentity(
  response: unknown,
): BenchmarkInferenceObservedIdentity | undefined {
  const model = reportedValue.safeParse(responseField(response, ["model"]));
  return model.success ? { model: model.data } : undefined;
}

/**
 * Whether a reported model satisfies the provider's pinning policy. A pinned
 * provider must report exactly the requested id. A provider-unpinned one may
 * report any model; its identity is recorded and compared across trials.
 */
export function isAcceptedBenchmarkInferenceModel(
  provider: Pick<IdentityPolicy, "modelPinning">,
  requestedModel: string,
  observedModel: string | null,
) {
  return provider.modelPinning === "provider-unpinned"
    ? observedModel !== null && observedModel.length > 0
    : observedModel === requestedModel;
}

/**
 * The trial inference receipt the database returns when inference closes. A
 * pinned receipt names the one model every request reported. A
 * provider-unpinned receipt also says whether the requests reported one
 * identity (`single`) or several (`mixed`); its model is null when they
 * reported several models.
 */
export const benchmarkInferenceReceiptIdentitySchema = z.object({
  observedModel: reportedValue.nullable(),
  modelPinning: z.literal("provider-unpinned").optional(),
  observedFingerprint: reportedValue.nullable().optional(),
  reportedIdentity: z.enum(["single", "mixed"]).optional(),
});

/**
 * Whether a closed trial receipt satisfies the provider's policy. A pinned
 * trial needs exactly the requested model. A provider-unpinned trial keeps its
 * receipt even when its identity is mixed: the frontier then excludes the
 * candidate, and the evidence stays inspectable.
 */
export function isAcceptedBenchmarkInferenceReceipt(
  provider: Pick<IdentityPolicy, "modelPinning">,
  requestedModel: string,
  receipt: z.infer<typeof benchmarkInferenceReceiptIdentitySchema>,
) {
  if (provider.modelPinning === "pinned")
    return receipt.modelPinning === undefined && receipt.observedModel === requestedModel;
  return (
    receipt.modelPinning === "provider-unpinned" &&
    receipt.reportedIdentity !== undefined &&
    (receipt.reportedIdentity === "mixed" || receipt.observedModel !== null)
  );
}
