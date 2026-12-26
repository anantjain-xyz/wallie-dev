import { describe, expect, it, vi } from "vitest";

import { MAX_WORKER_JOB_TIMEOUT_MS } from "@/env/worker";
import {
  reserveAttemptHandoff,
  VALIDATION_COMMAND_TAIL_MS,
  validationCommandRunwayMs,
} from "@/lib/pipeline/attempt-handoff";
import {
  MAX_VALIDATION_COMMAND_LENGTH,
  MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS,
  validationPlanSchema,
} from "./contracts";
import {
  carriedScreenshotProofs,
  carriedScreenshotProofList,
  loadCarriedValidationPlan,
  prepareValidationPlan,
  validationPlanInstructions,
} from "./plan";

describe("validation plan instructions", () => {
  it("matches the 24-hour worker attempt ceiling for command timeouts", () => {
    expect(MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS).toBe(MAX_WORKER_JOB_TIMEOUT_MS / 1000);
  });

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
    expect(instructions).not.toContain(
      `"timeoutSeconds":${MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS}`,
    );
    expect(instructions).toContain(
      `each timeout is 1–${MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS} seconds`,
    );
    expect(instructions).toContain("retained only up to 64 KiB and discarded when larger");
    expect(instructions).toContain("leaving headroom above its observed run time");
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

  it("states the per-command length limit the plan schema enforces", () => {
    const plan = (command: string) => ({
      version: 1,
      commands: [{ key: "tests", command, timeoutSeconds: 30, reports: [] }],
    });
    expect(
      validationPlanSchema.safeParse(plan("x".repeat(MAX_VALIDATION_COMMAND_LENGTH))).success,
    ).toBe(true);
    expect(
      validationPlanSchema.safeParse(plan("x".repeat(MAX_VALIDATION_COMMAND_LENGTH + 1))).success,
    ).toBe(false);
    expect(validationPlanInstructions("run-1")).toContain(
      `Each command string must be at most ${MAX_VALIDATION_COMMAND_LENGTH} characters`,
    );
  });

  it("tells the agent which repository directories a checkpoint refuses", () => {
    const rule = validationPlanInstructions("run-1")
      .split("\n")
      .find((line) => line.startsWith("- Do not add or edit files under any"));
    for (const directory of [".claude/", ".codex/", ".cursor/"])
      expect(rule).toContain(`\`${directory}\``);
    expect(rule).toContain("merging the base branch");
  });

  it("omits the budget without a deadline and never promises time that is not reserved", () => {
    expect(validationPlanInstructions("run-1")).not.toContain("guaranteed");
    const exhausted = validationPlanInstructions("run-1", -5_000);
    expect(exhausted).toContain("Almost no validation time remains");
    expect(exhausted).not.toContain("guaranteed");
  });
});

describe("carried validation plans", () => {
  const plan = {
    version: 1 as const,
    commands: [
      {
        key: "visual",
        command: "pnpm screenshot",
        timeoutSeconds: 60,
        reports: [
          { key: "desktop", path: "desktop.png", kind: "screenshot" as const, required: true },
          { key: "mobile", path: "mobile.png", kind: "screenshot" as const, required: false },
          { key: "report", path: "r.json", kind: "report" as const, required: true },
        ],
      },
    ],
  };

  it("lists screenshot proofs with their requiredness only", () => {
    expect(carriedScreenshotProofs(plan)).toEqual([
      { key: "visual/desktop", required: true },
      { key: "visual/mobile", required: false },
    ]);
    expect(carriedScreenshotProofList(plan)).toBe(
      "visual/desktop (required)\nvisual/mobile (optional)",
    );
    expect(carriedScreenshotProofList({ version: 1, commands: [] })).toBe("");
  });

  it("seeds the plan file with a validated plan, or an empty one", async () => {
    const writeFile = vi.fn();
    await prepareValidationPlan({ writeFile } as never, "run-2", plan);
    expect(JSON.parse(writeFile.mock.calls[0][1])).toEqual(plan);
    expect(writeFile.mock.calls[0][2]).toEqual({ mode: 0o600 });
    await prepareValidationPlan({ writeFile } as never, "run-2");
    expect(JSON.parse(writeFile.mock.calls[1][1])).toEqual({ version: 1, commands: [] });
    await expect(
      prepareValidationPlan({ writeFile } as never, "run-2", { version: 3 } as never),
    ).rejects.toThrow();
  });

  it("loads only a parseable plan of the same session", async () => {
    const filters: Array<[string, unknown]> = [];
    const admin = (data: unknown, error: unknown = null) => ({
      from: () => {
        const builder = {
          select: () => builder,
          eq: (column: string, value: unknown) => {
            filters.push([column, value]);
            return builder;
          },
          maybeSingle: async () => ({ data, error }),
        };
        return builder;
      },
    });
    const source = { sessionId: "s", workspaceId: "w", runId: "r" };
    expect(await loadCarriedValidationPlan(admin({ plan }) as never, source)).toEqual(plan);
    expect(filters).toEqual([
      ["run_id", "r"],
      ["session_id", "s"],
      ["workspace_id", "w"],
    ]);
    expect(
      await loadCarriedValidationPlan(admin({ plan: { version: 9 } }) as never, source),
    ).toBeNull();
    expect(await loadCarriedValidationPlan(admin(null, { code: "x" }) as never, source)).toBeNull();
  });
});
