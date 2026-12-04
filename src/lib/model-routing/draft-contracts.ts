import { z } from "zod";

import { modelRoutingConstraintsSchema, routingTaskClassDetailsSchema } from "./contracts";

const id = z.string().uuid().toLowerCase();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().min(2).max(10_000);

export const routingDraftRequestSchema = z.strictObject({
  requestId: id,
  candidateKey: hash,
  scorerRevisionId: id,
  suiteRevisionId: id,
  taskClass: routingTaskClassDetailsSchema,
  constraints: modelRoutingConstraintsSchema,
});

export const routingDraftResponseSchema = z.strictObject({
  draftId: id,
  canonicalDigest: hash,
});

const decimalUsd = z.string().regex(/^\d+(?:\.\d+)?$/);
const routingDraftEvidenceFields = {
  experimentId: id,
  candidateKey: hash,
  suite: z.strictObject({
    id,
    revisionId: id,
    purpose: z.enum(["regression", "holdout"]),
    name: z.string(),
  }),
  scorerRevisionId: id,
  scorerName: z.string(),
  taskClassName: z.string(),
  definitionDigest: hash,
  replayPolicyRevisionId: id,
  replayPolicyDigest: hash,
  ruleId: id,
  capturedAt: z.string().datetime({ offset: true }),
  qualityPassRateBps: z.number().int().min(0).max(10_000),
  resolvedTrials: count,
  constraints: modelRoutingConstraintsSchema,
  p95WallLatencyMs: z.number().int().nonnegative().nullable(),
  isRecommended: z.boolean(),
  /**
   * Present only on receipts of a per-stage (version 2) policy: the stage slug
   * whose trials the evidence counts. Absent means the whole comparison.
   */
  evidenceStageSlug: z.string().min(1).optional(),
};

/**
 * Version 1 receipts carry measured cost. Version 2 receipts carry cost priced
 * from measured tokens and the exact price revisions pinned when the comparison
 * was frozen. Priced cost is never reported as measured.
 */
export const routingDraftEvidenceSchema = z.discriminatedUnion("version", [
  z.strictObject({
    version: z.literal(1),
    ...routingDraftEvidenceFields,
    measuredMeanCostUsd: decimalUsd,
  }),
  z.strictObject({
    version: z.literal(2),
    ...routingDraftEvidenceFields,
    meanCostUsd: decimalUsd,
    costProvenance: z.literal("priced"),
    priceRevisionIds: z.array(id).min(1).max(16),
  }),
]);

export type RoutingDraftRequest = z.infer<typeof routingDraftRequestSchema>;
export type RoutingDraftEvidence = z.infer<typeof routingDraftEvidenceSchema>;

export type RoutingEvidenceCost = {
  provenance: "measured" | "priced";
  meanCostUsd: string;
  priceRevisionIds: string[];
};

/** Reads the mean cost and its provenance from either receipt version. */
export function routingEvidenceCost(evidence: RoutingDraftEvidence): RoutingEvidenceCost {
  return evidence.version === 1
    ? { provenance: "measured", meanCostUsd: evidence.measuredMeanCostUsd, priceRevisionIds: [] }
    : {
        provenance: evidence.costProvenance,
        meanCostUsd: evidence.meanCostUsd,
        priceRevisionIds: evidence.priceRevisionIds,
      };
}

export const routingEvidenceCostLabels = {
  measured: "Measured mean cost",
  priced: "Priced mean cost",
} as const satisfies Record<RoutingEvidenceCost["provenance"], string>;
