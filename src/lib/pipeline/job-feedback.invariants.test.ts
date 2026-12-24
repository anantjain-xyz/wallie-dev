import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadJobFeedback } from "./job-feedback";

type Row = Record<string, string | number | null>;

/** An in-memory PostgREST: applies every filter, order and limit the loader asks for. */
function database(tables: Record<string, Row[]>): SupabaseClient<Database> {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const query = {
        select: () => query,
        eq(column: string, value: unknown) {
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        neq(column: string, value: unknown) {
          rows = rows.filter((row) => row[column] !== value);
          return query;
        },
        order(column: string, { ascending }: { ascending: boolean }) {
          rows.sort((a, b) => Number(a[column]) - Number(b[column]));
          if (!ascending) rows.reverse();
          return query;
        },
        limit(count: number) {
          rows = rows.slice(0, count);
          return query;
        },
        maybeSingle: async () =>
          rows.length > 1
            ? { data: null, error: new Error("More than one row") }
            : { data: rows[0] ?? null, error: null },
      };
      return query;
    },
  } as unknown as SupabaseClient<Database>;
}

const scope = { session_id: "session", workspace_id: "workspace" };
const stage = "stage";

describe("feedback for a job of a submitted revision", () => {
  // Fix: 65c5734c (#586)
  it("is exactly the submitted batch for the original job and every retry bound to it, and an error once the batch is gone", async () => {
    const text = fc.string({ minLength: 1, maxLength: 40 });
    const submitted = fc.record({
      text,
      /** Jobs bound to the batch: the first is the one it was submitted with. */
      retries: fc.integer({ min: 1, max: 3 }),
      batchMissing: fc.oneof(
        { arbitrary: fc.constant(false), weight: 3 },
        { arbitrary: fc.constant(true), weight: 1 },
      ),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(submitted, { minLength: 1, maxLength: 4 }),
        fc.array(text, { maxLength: 3 }),
        async (batches, notes) => {
          const admin = database({
            artifact_feedback_batches: batches.flatMap((batch, index) =>
              batch.batchMissing
                ? []
                : [
                    {
                      id: `batch-${index}`,
                      ...scope,
                      stage_id: stage,
                      job_id: `job-${index}-0`,
                      rendered_feedback_text: batch.text,
                    },
                  ],
            ),
            artifact_feedback_batch_jobs: batches.flatMap((batch, index) =>
              Array.from({ length: batch.retries + 1 }, (_, attempt) => ({
                job_id: `job-${index}-${attempt}`,
                batch_id: `batch-${index}`,
                ...scope,
              })),
            ),
            session_artifact_feedback: notes.map((note, index) => ({
              id: `note-${index}`,
              ...scope,
              stage_id: stage,
              target_version: index + 1,
              feedback_text: `Whole-stage note: ${note}`,
            })),
          });
          for (const [index, batch] of batches.entries()) {
            for (let attempt = 0; attempt <= batch.retries; attempt++) {
              const loaded = await loadJobFeedback(
                admin,
                { id: `job-${index}-${attempt}`, ...scope },
                stage,
              ).then(
                (feedback) => feedback?.body ?? null,
                () => new Error("refused"),
              );
              expect(loaded, `batch ${index}, attempt ${attempt}`).toEqual(
                batch.batchMissing ? new Error("refused") : batch.text,
              );
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
