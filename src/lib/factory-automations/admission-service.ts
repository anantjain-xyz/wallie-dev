import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/supabase/database.types";

import { automationDenialReasonSchema, automationPendingReasonSchema } from "./operator-contracts";

type Admin = Pick<SupabaseClient<Database>, "rpc">;
const occurrenceBatchSize = 4;
const occurrenceTimeoutMs = 8_000;
const id = z.string().uuid().toLowerCase();
const timestamp = z.string().datetime({ offset: true });

const occurrenceReceipt = z.strictObject({
  occurrenceId: id,
  workspaceId: id,
  factoryId: id,
  automationId: id,
  revisionId: id,
  attemptCount: z.number().int().nonnegative().safe(),
  recordedAt: timestamp,
  replayed: z.boolean(),
});

const occurrenceReceiptSchema = z.discriminatedUnion("status", [
  occurrenceReceipt.extend({
    status: z.literal("pending"),
    reason: automationPendingReasonSchema.nullable(),
    sessionId: z.null(),
    mutationReceiptId: z.null(),
    nextAttemptAt: timestamp,
    settledAt: z.null(),
  }),
  occurrenceReceipt.extend({
    status: z.literal("admitted"),
    reason: z.null(),
    sessionId: id,
    mutationReceiptId: id,
    nextAttemptAt: z.null(),
    settledAt: timestamp,
  }),
  occurrenceReceipt.extend({
    status: z.literal("denied"),
    reason: automationDenialReasonSchema,
    sessionId: z.null(),
    mutationReceiptId: z.null(),
    nextAttemptAt: z.null(),
    settledAt: timestamp,
  }),
]);

export async function drainFactoryAutomationOccurrences(admin: Admin) {
  const signal = AbortSignal.timeout(occurrenceTimeoutMs);
  for (let attempt = 0; attempt < occurrenceBatchSize && !signal.aborted; attempt++) {
    const { data, error } = await admin
      .rpc("admit_next_factory_automation_occurrence")
      .abortSignal(signal);
    if (error) throw new Error("Could not admit factory automation occurrences.", { cause: error });
    if (data === null) return;
    occurrenceReceiptSchema.parse(data);
  }
}
