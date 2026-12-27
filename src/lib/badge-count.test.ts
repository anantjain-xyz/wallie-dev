import { describe, expect, it } from "vitest";

import { formatBadgeCount } from "./badge-count";

describe("badge counts", () => {
  it.each([
    [0, "0"],
    [1, "1"],
    [42, "42"],
    [99, "99"],
    [100, "99+"],
    [1234, "99+"],
  ])("formats %i as %s", (total, label) => {
    expect(formatBadgeCount(total)).toBe(label);
  });
});
