import { z } from "zod";

/**
 * Per-pipeline opt-out of merging the canonical PR when the final stage is
 * approved. Separate from the versioned delivery policy: no row means ON.
 */
export const mergeOnApprovalSettingSchema = z
  .object({
    pipelineId: z.string().uuid(),
    mergeOnApproval: z.boolean(),
    /** 0 when the pipeline has never saved a setting. */
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    updatedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type MergeOnApprovalSetting = z.infer<typeof mergeOnApprovalSettingSchema>;

export const mergeOnApprovalUpdateSchema = z
  .object({
    pipelineId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    mergeOnApproval: z.boolean(),
  })
  .strict();

export function defaultMergeOnApprovalSetting(pipelineId: string): MergeOnApprovalSetting {
  return { pipelineId, mergeOnApproval: true, revision: 0, updatedAt: null };
}

export function mapMergeOnApprovalSetting(row: {
  pipeline_id: string;
  merge_on_approval: boolean;
  revision: number;
  updated_at: string;
}): MergeOnApprovalSetting {
  return mergeOnApprovalSettingSchema.parse({
    pipelineId: row.pipeline_id,
    mergeOnApproval: row.merge_on_approval,
    revision: row.revision,
    updatedAt: row.updated_at,
  });
}

export const mergeOnApprovalResponseSchema = z
  .object({ setting: mergeOnApprovalSettingSchema })
  .strict();
