import { z } from "zod";

import { reviewEvidenceDeliverySchema } from "@/lib/pipeline/review-delivery-contracts";

const shaSchema = z.string().regex(/^[a-f0-9]{40}$/);
export const reviewEvidenceResponseSchema = z
  .object({ delivery: reviewEvidenceDeliverySchema.nullable() })
  .strict();

export const prDiffFileSchema = z.object({
  filename: z.string().min(1).max(1000),
  previousFilename: z.string().min(1).max(1000).nullable(),
  status: z.enum(["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"]),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changes: z.number().int().nonnegative(),
  patch: z.string().nullable(),
  patchTruncated: z.boolean(),
  patchUnavailable: z.boolean(),
  blobUrl: z.string().url().nullable(),
});

export const prDiffSchema = z.object({
  repositoryFullName: z.string().max(200),
  prNumber: z.number().int().positive().safe(),
  url: z.string().url(),
  headSha: shaSchema,
  baseSha: shaSchema,
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  files: z.array(prDiffFileSchema).max(100),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  truncated: z.boolean(),
  limits: z.object({
    maxFiles: z.number().int().positive(),
    maxPatchLines: z.number().int().positive(),
    maxPatchCharacters: z.number().int().positive(),
  }),
});

export const prDiffResponseSchema = z.object({ diff: prDiffSchema }).strict();

export type PrDiff = z.infer<typeof prDiffSchema>;
export type PrDiffFile = z.infer<typeof prDiffFileSchema>;
