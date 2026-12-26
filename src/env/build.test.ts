import { describe, expect, it } from "vitest";

import { skipsBuildTypecheck } from "@/env/build";

describe("WALLIE_SKIP_BUILD_TYPECHECK", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["0", false],
    ["1", true],
    [" 1 ", true],
  ])("reads %j as %s", (value, expected) => {
    expect(skipsBuildTypecheck({ WALLIE_SKIP_BUILD_TYPECHECK: value })).toBe(expected);
  });

  it.each(["true", "false", "2"])("fails the build on %j", (value) => {
    expect(() => skipsBuildTypecheck({ WALLIE_SKIP_BUILD_TYPECHECK: value })).toThrow(
      "WALLIE_SKIP_BUILD_TYPECHECK",
    );
  });
});
