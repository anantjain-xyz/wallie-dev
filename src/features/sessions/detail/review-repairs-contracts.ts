import { z } from "zod";

/**
 * Automatic repairs started (or declined) while a session was held before
 * review. Check names and conclusions come from GitHub: untrusted plain text,
 * rendered only as React text.
 */
export const reviewRepairSchema = z.object({
  id: z.string().uuid(),
  reason: z.enum(["ci_failure"]),
  outcome: z.enum(["started", "skipped", "completed", "run_failed", "run_canceled", "superseded"]),
  skipReason: z
    .enum([
      "execution_budget_exhausted",
      "repair_limit_reached",
      "execution_unavailable",
      "repair_unsupported",
    ])
    .nullable(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  prNumber: z.number().int().positive(),
  artifactVersion: z.number().int().positive(),
  repairNumber: z.number().int().positive(),
  repairLimit: z.number().int().positive(),
  /** The session's repair budget at start; null without an execution policy. */
  attemptsUsed: z.number().int().nonnegative().nullable(),
  attemptsLimit: z.number().int().nonnegative().nullable(),
  failedChecks: z
    .array(
      z.object({
        kind: z.enum(["check_run", "status", "workflow_run"]),
        name: z.string().min(1).max(200),
        conclusion: z.string().max(100).nullable(),
      }),
    )
    .max(100),
  runId: z.string().uuid().nullable(),
  createdAt: z.string().datetime({ offset: true }),
  finishedAt: z.string().datetime({ offset: true }).nullable(),
});

export type ReviewRepair = z.infer<typeof reviewRepairSchema>;

export const reviewRepairsResponseSchema = z
  .object({ repairs: z.array(reviewRepairSchema).max(20) })
  .strict();

export type ReviewRepairsResponse = z.infer<typeof reviewRepairsResponseSchema>;
