import { describe, expect, it } from "vitest";

import { fullDatabaseIdSchema } from "./graphql-ids";

describe("fullDatabaseIdSchema", () => {
  it("reads a BigInt string beyond 32 bits", () => {
    expect(fullDatabaseIdSchema.parse("4837082885")).toBe(4837082885);
    expect(fullDatabaseIdSchema.parse(String(Number.MAX_SAFE_INTEGER))).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it("accepts a number, should GitHub ever send one", () => {
    expect(fullDatabaseIdSchema.parse(4837082885)).toBe(4837082885);
  });

  it.each([
    null,
    "",
    "0",
    "-5",
    "012",
    "1.5",
    "1e3",
    " 12",
    "0x10",
    "9007199254740993",
    "99999999999999999999",
    0,
    -1,
    1.5,
    Number.NaN,
  ])("reads %j as absent", (value) => {
    expect(fullDatabaseIdSchema.parse(value)).toBeNull();
  });
});
