import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createSessionPayloadSchema } from "@/features/sessions/create";

const padding = fc.constantFrom("", " ", "\n", "\t ");
const padded = (value: fc.Arbitrary<string>) =>
  fc.tuple(padding, value, padding).map((parts) => parts.join(""));

const blank = fc.constantFrom(undefined, null, "", " ", "\n\t ");
const filledPrompt = fc.string({ minLength: 1 }).filter((value) => value.trim() !== "");
const issuePath = fc
  .tuple(
    fc.constantFrom("acme", "wallie-dev"),
    fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{1,5}$/),
    fc.integer({ max: 99_999, min: 1 }),
    fc.constantFrom("", "/", "/fix-the-login-page", "/fix-it?view=1", "/fix-it#comment-2"),
  )
  .map(([workspace, team, number, rest]) => `/${workspace}/issue/${team}-${number}${rest}`);
const linearLink = padded(
  fc
    .tuple(fc.constantFrom("https://linear.app", "https://acme.linear.app"), issuePath)
    .map((parts) => parts.join("")),
);
const otherLink = padded(
  fc.oneof(
    fc
      .tuple(
        fc.constantFrom("https://example.com", "https://notlinear.app", "ftp://linear.app", ""),
        issuePath,
      )
      .map((parts) => parts.join("")),
    fc.constantFrom("https://linear.app/acme", "https://linear.app/acme/issue/", "WAL-12", "x"),
  ),
);

describe("createSessionPayloadSchema", () => {
  // Fix: dad890e4 (#323)
  it("accepts a payload exactly when it has a prompt or a Linear issue link, and any link it has names a Linear issue", () => {
    const prompt = fc.oneof(
      blank.map((value) => ({ filled: false, value })),
      filledPrompt.map((value) => ({ filled: true, value })),
    );
    fc.assert(
      fc.property(
        prompt,
        blank,
        blank,
        linearLink,
        otherLink,
        fc.uuid(),
        (prompt, noPrompt, noLink, issue, other, workspaceId) => {
          const accepts = (promptMd: unknown, linearIssueUrl: unknown) =>
            createSessionPayloadSchema.safeParse({ linearIssueUrl, promptMd, workspaceId }).success;
          expect(accepts(prompt.value, noLink)).toBe(prompt.filled);
          expect(accepts(prompt.value, issue)).toBe(true);
          expect(accepts(noPrompt, issue)).toBe(true);
          expect(accepts(prompt.value, other)).toBe(false);
        },
      ),
    );
  });
});
