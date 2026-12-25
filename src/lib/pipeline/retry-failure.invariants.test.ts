import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { InMemoryDatabase } from "./processor-world.fixtures";
import { loadPreviousStageFailure, MAX_PREVIOUS_FAILURE_CHARS } from "./retry-failure";

const RETRY = {
  created_at: "2026-12-10T10:00:00.000Z",
  id: "job-retry",
  session_id: "sess-1",
  stage_id: "stage-build",
  workspace_id: "ws-1",
};
const minutesAfterRetry = (minutes: number) =>
  new Date(Date.parse(RETRY.created_at) + minutes * 60_000).toISOString();

const otherOrOwn = (own: string, other: string) =>
  fc.oneof({ arbitrary: fc.constant(own), weight: 5 }, fc.constant(other));
const recordedError = fc.oneof(
  fc.constantFrom(null, "", "  \n "),
  fc.string({ maxLength: 40 }),
  fc
    .tuple(fc.constantFrom("x", " y", "é "), fc.integer({ max: 4100, min: 1900 }))
    .map(([text, repeat]) => text.repeat(repeat)),
);
const history = fc.uniqueArray(
  fc.record({
    last_error: recordedError,
    // Jobs after the retry exist when a later attempt was queued meanwhile.
    minutes: fc.integer({ max: 10, min: -60 }).filter((minutes) => minutes !== 0),
    session_id: otherOrOwn(RETRY.session_id, "sess-2"),
    stage_id: otherOrOwn(RETRY.stage_id, "stage-plan"),
    status: fc.constantFrom("error", "error", "success", "canceled", "running"),
  }),
  { maxLength: 8, selector: ({ minutes }) => minutes },
);

describe("the failure a manual Retry is told about", () => {
  // Fix: 01bd65a4 (#1185)
  it("is the error of the job right before it on the same stage, shortened, and nothing when that job did not fail with one", async () => {
    await fc.assert(
      fc.asyncProperty(history, async (jobs) => {
        const database = new InMemoryDatabase({
          agent_jobs: [
            { ...RETRY, last_error: "the retry's own row", status: "running" },
            ...jobs.map(({ minutes, ...job }, index) => ({
              ...job,
              created_at: minutesAfterRetry(minutes),
              id: `job-${index}`,
              workspace_id: RETRY.workspace_id,
            })),
          ],
        });
        let preceding: (typeof jobs)[number] | undefined;
        for (const job of jobs) {
          const sameStage = job.session_id === RETRY.session_id && job.stage_id === RETRY.stage_id;
          if (!sameStage || job.minutes > 0) continue;
          if (!preceding || job.minutes > preceding.minutes) preceding = job;
        }
        const reason = preceding?.status === "error" ? (preceding.last_error ?? "").trim() : "";

        const failure = await loadPreviousStageFailure(database.client, RETRY);

        if (reason.length <= MAX_PREVIOUS_FAILURE_CHARS) {
          expect(failure).toBe(reason || null);
        } else {
          expect(failure).toBe(`${reason.slice(0, MAX_PREVIOUS_FAILURE_CHARS)}…`);
        }
      }),
      { numRuns: 200 },
    );
  });
});
