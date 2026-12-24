import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The parity check keeps its pattern private, so it is read from that file.
const parityCheck = readFileSync(
  fileURLToPath(new URL("./inference-providers.sql-parity.test.ts", import.meta.url)),
  "utf8",
);

function portablePattern() {
  const literal = /const portablePattern =\s*\/(.+)\/;\n/.exec(parityCheck)?.[1];
  if (!literal) throw new Error("The parity check no longer declares portablePattern.");
  return new RegExp(literal);
}

describe("inference provider SQL parity invariants", () => {
  // Fix: 3a1fa312 (#1011)
  it("accepts a repetition bound exactly when Postgres can compile it, for every bound up to 1,000", () => {
    const pattern = portablePattern();
    const accepted = Array.from({ length: 1001 }, (_, bound) => bound).filter((bound) =>
      pattern.test(`^gpt-[0-9]{${bound}}$`),
    );
    // Postgres compiles bounds up to RE_DUP_MAX, which is 255.
    expect(accepted).toEqual(Array.from({ length: 256 }, (_, bound) => bound));
  });
});
