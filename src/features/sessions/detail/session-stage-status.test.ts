import { expect, it } from "vitest";
import { stageStatusMood } from "./session-stage-status";

it.each([
  ["Run in progress", "working"],
  ["Publishing pull request…", "working"],
  ["Starting the run", "thinking"],
  ["Changes requested", "thinking"],
  ["Ready for your review", "review"],
  ["Run failed", "concerned"],
  ["Run canceled", "concerned"],
  ["No recent activity", "concerned"],
  ["Run status unavailable", "concerned"],
  ["Queued", "idle"],
  ["Waiting for a run", "idle"],
  ["Loading run status…", "idle"],
] as const)("gives Wallie a mood for %s", (label, mood) => {
  expect(stageStatusMood(label)).toBe(mood);
});
