import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createWorkspaceInputSchema, slugifyWorkspaceName } from "./workspaces";

const word = fc.stringMatching(/^[a-zA-Z0-9]{1,12}$/);
const separator = fc.constantFrom(" ", "-", " - ", "_", "é", "日本", "!?");
const name = fc.oneof(
  { weight: 3, arbitrary: fc.string({ unit: "binary", maxLength: 100 }) },
  {
    weight: 6,
    arbitrary: fc
      .array(fc.tuple(word, separator), { minLength: 1, maxLength: 20 })
      .map((parts) => parts.flat().join("")),
  },
  // Long first words put the 63-character cut on, before or after a separator.
  {
    weight: 3,
    arbitrary: fc
      .tuple(fc.integer({ min: 60, max: 80 }), separator, word)
      .map(([length, gap, last]) => "a".repeat(length) + gap + last),
  },
);

describe("slugifyWorkspaceName", () => {
  // Fix: ad54f2a7 (#1251)
  it("derives an address of at most 63 characters that the create form accepts from every name", () => {
    fc.assert(
      fc.property(name, (value) => {
        const slug = slugifyWorkspaceName(value);
        expect(slug.length, slug).toBeLessThanOrEqual(63);
        expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
        expect(createWorkspaceInputSchema.safeParse({ name: "Acme", slug }).success).toBe(true);
      }),
      { numRuns: 1_000 },
    );
  });
});
