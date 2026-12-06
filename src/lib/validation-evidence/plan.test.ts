import { describe, expect, it } from "vitest";

import {
  reserveAttemptHandoff,
  VALIDATION_COMMAND_TAIL_MS,
  validationCommandRunwayMs,
} from "@/lib/pipeline/attempt-handoff";
import { validationPlanInstructions } from "./plan";

describe("validation plan instructions", () => {
  it("states the guaranteed validation time derived from the attempt reserves", () => {
    const now = Date.parse("2026-12-05T00:00:00Z");
    const handoff = reserveAttemptHandoff(now + 30 * 60_000, true, now);
    const guaranteedMs = validationCommandRunwayMs(
      handoff.validationDeadlineMs,
      handoff.agentDeadlineMs,
    );
    expect(guaranteedMs).toBe(8 * 60_000 - VALIDATION_COMMAND_TAIL_MS);
    const instructions = validationPlanInstructions("run-1", guaranteedMs);
    expect(instructions).toContain("/tmp/wallie-validation-plan-run-1.json");
    expect(instructions).toContain("About 448 seconds are guaranteed for it");
    // Wallie's own preparation spends part of the window before any command.
    expect(instructions).toContain(
      "first captures the source and saves the plan inside that window",
    );
    expect(instructions).toContain("fits well inside 448 seconds");
    // The maximum stays a documented limit, never the suggested default.
    expect(instructions).not.toContain('"timeoutSeconds":300');
    expect(instructions).toContain("each timeout is 1–300 seconds");
    expect(instructions).toContain("retained only up to 64 KiB and discarded when larger");
  });

  it("follows a shorter attempt deadline rather than a fixed number", () => {
    const now = Date.parse("2026-12-05T00:00:00Z");
    const handoff = reserveAttemptHandoff(now + 12 * 60_000, true, now);
    const instructions = validationPlanInstructions(
      "run-1",
      validationCommandRunwayMs(handoff.validationDeadlineMs, handoff.agentDeadlineMs),
    );
    // One third (240 s) is reserved, one sixth (120 s) of it for finalization.
    expect(instructions).toContain("About 88 seconds are guaranteed");
  });

  it("omits the budget without a deadline and never promises time that is not reserved", () => {
    expect(validationPlanInstructions("run-1")).not.toContain("guaranteed");
    const exhausted = validationPlanInstructions("run-1", -5_000);
    expect(exhausted).toContain("Almost no validation time remains");
    expect(exhausted).not.toContain("guaranteed");
  });
});
