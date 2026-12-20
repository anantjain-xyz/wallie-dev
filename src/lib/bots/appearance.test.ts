import { describe, expect, it } from "vitest";

import {
  BOT_COLORS,
  BOT_JOB_MAX_CHARACTERS,
  BOT_LOOKS,
  BOT_PREVIEW_MAX_CHARACTERS,
  DEFAULT_BOT_COLOR,
  DEFAULT_BOT_LOOK,
  botJobProblem,
  isBotColor,
  isBotLook,
  normalizeBotJob,
} from "./appearance";

describe("bot appearance", () => {
  // supabase/tests/bot_profile.sql pins internal.bot_profile_limits() to the same values.
  it("matches internal.bot_profile_limits()", () => {
    expect(BOT_LOOKS).toEqual(["classic", "scout", "boxy", "dot", "sparky", "visor"]);
    expect(BOT_COLORS).toEqual([
      "indigo",
      "orange",
      "teal",
      "amber",
      "pink",
      "green",
      "sky",
      "slate",
    ]);
    expect(BOT_JOB_MAX_CHARACTERS).toBe(600);
    expect(BOT_PREVIEW_MAX_CHARACTERS).toBe(140);
    expect(DEFAULT_BOT_LOOK).toBe("classic");
    expect(DEFAULT_BOT_COLOR).toBe("indigo");
  });

  it("accepts exactly the listed keys", () => {
    for (const look of BOT_LOOKS) expect(isBotLook(look)).toBe(true);
    for (const color of BOT_COLORS) expect(isBotColor(color)).toBe(true);
    for (const value of ["Classic", "", "robot", null, 1, "indigo"])
      expect(isBotLook(value)).toBe(false);
    for (const value of ["Indigo", "", "#4f46e5", "red", undefined, "classic"]) {
      expect(isBotColor(value)).toBe(false);
    }
  });
});

describe("botJobProblem", () => {
  it("normalizes like internal.normalize_bot_job", () => {
    expect(normalizeBotJob("  Find prior art.\r\nSummarise it.\tTwice.\r\n\n\u3000")).toBe(
      "Find prior art.\nSummarise it.\tTwice.",
    );
  });

  it("allows an empty job, several lines and tabs", () => {
    expect(botJobProblem("")).toBeNull();
    expect(botJobProblem("  \n ")).toBeNull();
    expect(botJobProblem("One\nTwo\tthree")).toBeNull();
  });

  it("counts code points after trimming", () => {
    expect(botJobProblem(`  ${"é".repeat(BOT_JOB_MAX_CHARACTERS)}  `)).toBeNull();
    expect(botJobProblem("\u{1F600}".repeat(BOT_JOB_MAX_CHARACTERS))).toBeNull();
    expect(botJobProblem("j".repeat(BOT_JOB_MAX_CHARACTERS + 1))).toBe("too_long");
  });

  it("refuses control and invisible formatting characters", () => {
    expect(botJobProblem("ring\u0007")).toBe("control_characters");
    expect(botJobProblem("a\u0085b")).toBe("control_characters");
    expect(botJobProblem("zero\u200bwidth")).toBe("invisible_characters");
    expect(botJobProblem("flip\u202eme")).toBe("invisible_characters");
    expect(botJobProblem("a\u2066b")).toBe("invisible_characters");
  });
});
