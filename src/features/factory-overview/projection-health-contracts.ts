// The browser parses these receipts on Insights and Settings. Stay on the Zod 3
// entry that other client code already ships: importing "zod/v4" here added
// about 210 KB of JavaScript to Insights on its own.
import { z } from "zod";

const timestamp = z.string().datetime({ offset: true }).nullable();
export const projectionActionSchema = z.enum(["pause", "resume", "rebuild"]);

export const projectionHealthSchema = z.object({
  status: z.enum(["ready", "building", "paused", "failed", "unavailable"]),
  canManage: z.boolean(),
  paused: z.boolean(),
  pausedAt: timestamp,
  oldestPendingAt: timestamp,
  lagSeconds: z.number().nonnegative().nullable(),
  lastAttemptAt: timestamp,
  lastSuccessAt: timestamp,
  sourceSnapshotAt: timestamp,
  failedAt: timestamp,
  retryAfter: timestamp,
  failedAttempts: z.number().int().nonnegative(),
  rebuild: z.object({
    state: z.enum(["idle", "queued", "building", "completed"]),
    requestedAt: timestamp,
    completedAt: timestamp,
  }),
  evaluatedAt: z.string().datetime({ offset: true }),
});

export type ProjectionAction = z.infer<typeof projectionActionSchema>;
export type ProjectionHealth = z.infer<typeof projectionHealthSchema>;
