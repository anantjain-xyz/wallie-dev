import { expect, it } from "vitest";

import { mapActivityEvent } from "@/features/wallie/activity-events";

const event = (payload: object) => ({
  agent_run_id: "run-1",
  attempt_count: 1,
  created_at: "2026-11-14T00:00:00.000Z",
  kind: "terminal",
  payload,
  schema_version: 1,
  sequence: 1,
});

it("counts only a completed ending as a completion", () => {
  const kind = (payload: object) => mapActivityEvent(event(payload), "run-1", 1)?.kind;

  expect(kind({ status: "completed", summary: "Done" })).toBe("completion");
  expect(kind({ status: "failed", message: "claude CLI exited with code 1" })).toBe("error");
  // Older failed runs stored their usage under this ending, ahead of the error.
  expect(
    kind({ status: "incomplete", summary: "Claude Code reported usage before a nonzero exit" }),
  ).toBeUndefined();
});
