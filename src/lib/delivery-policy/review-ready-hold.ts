import { z } from "zod";

/** Settle window bounds, mirrored by the SQL check constraint. */
export const REVIEW_READY_SETTLE_MIN_SECONDS = 300;
export const REVIEW_READY_SETTLE_MAX_SECONDS = 14_400;
export const REVIEW_READY_SETTLE_DEFAULT_SECONDS = 1_800;

const settleTimeoutSeconds = z
  .number()
  .int()
  .min(REVIEW_READY_SETTLE_MIN_SECONDS)
  .max(REVIEW_READY_SETTLE_MAX_SECONDS);

/**
 * Per-pipeline opt-in that holds a code session's review gate until its PR is
 * review-ready. Separate from the versioned delivery policy: no row means off.
 */
export const reviewReadyHoldSettingSchema = z
  .object({
    pipelineId: z.string().uuid(),
    holdUntilReviewReady: z.boolean(),
    settleTimeoutSeconds,
    /** Automatic CI repair while held; only ever true together with the hold. */
    autoRepairCi: z.boolean(),
    /**
     * Automatic repair of automated-reviewer (bot) comment threads while held;
     * only ever true together with the hold.
     */
    autoRepairReviewComments: z.boolean(),
    /** 0 when the pipeline has never saved a setting. */
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    updatedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type ReviewReadyHoldSetting = z.infer<typeof reviewReadyHoldSettingSchema>;

export const reviewReadyHoldResponseSchema = z.object({ setting: reviewReadyHoldSettingSchema });

export const reviewReadyHoldUpdateSchema = z
  .object({
    pipelineId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    holdUntilReviewReady: z.boolean(),
    settleTimeoutSeconds,
    /**
     * Omitted by clients that predate automatic repair: the saved opt-in is
     * then kept while the hold stays on (and always cleared with it).
     */
    autoRepairCi: z.boolean().optional(),
    /**
     * Omitted by clients that predate automated-review repair: kept like
     * `autoRepairCi`. Sent only together with `autoRepairCi`.
     */
    autoRepairReviewComments: z.boolean().optional(),
  })
  .strict()
  .refine((update) => !update.autoRepairCi || update.holdUntilReviewReady, {
    message: "Automatic CI repair requires holding review until the pull request is ready.",
    path: ["autoRepairCi"],
  })
  .refine((update) => !update.autoRepairReviewComments || update.holdUntilReviewReady, {
    message:
      "Automatic review-comment repair requires holding review until the pull request is ready.",
    path: ["autoRepairReviewComments"],
  })
  .refine(
    (update) => update.autoRepairReviewComments === undefined || update.autoRepairCi !== undefined,
    {
      message: "Send the CI repair setting together with the review-comment repair setting.",
      path: ["autoRepairCi"],
    },
  );

export type ReviewReadyHoldUpdate = z.infer<typeof reviewReadyHoldUpdateSchema>;

export function defaultReviewReadyHoldSetting(pipelineId: string): ReviewReadyHoldSetting {
  return {
    pipelineId,
    holdUntilReviewReady: false,
    settleTimeoutSeconds: REVIEW_READY_SETTLE_DEFAULT_SECONDS,
    autoRepairCi: false,
    autoRepairReviewComments: false,
    revision: 0,
    updatedAt: null,
  };
}

export function mapReviewReadyHoldSetting(row: {
  pipeline_id: string;
  hold_until_review_ready: boolean;
  settle_timeout_seconds: number;
  auto_repair_ci: boolean;
  auto_repair_review_comments: boolean;
  revision: number;
  updated_at: string;
}): ReviewReadyHoldSetting {
  return reviewReadyHoldSettingSchema.parse({
    pipelineId: row.pipeline_id,
    holdUntilReviewReady: row.hold_until_review_ready,
    settleTimeoutSeconds: row.settle_timeout_seconds,
    autoRepairCi: row.auto_repair_ci,
    autoRepairReviewComments: row.auto_repair_review_comments,
    revision: row.revision,
    updatedAt: row.updated_at,
  });
}
