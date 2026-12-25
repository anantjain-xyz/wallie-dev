import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { CanonicalPrApiError, createCanonicalPrApi } from "./canonical-pr-api";

async function createWith(body: unknown) {
  const api = createCanonicalPrApi({
    repositoryFullName: "acme/app",
    repositoryNumericId: 777,
    branchName: "wallie/sessions/session/epoch",
    baseBranch: "main",
    token: "token",
    signal: new AbortController().signal,
    fetcher: async () => Response.json(body, { status: 422 }),
  });
  return api.create({ title: "Session", body: "Body" }).then(
    () => undefined,
    (error: unknown) => error,
  );
}

type Entry = { resource?: string; code?: string; field?: string; message?: string };
const branch = fc.constantFrom("main", "develop", "wallie/sessions/a/b", "release/2026.12");
/** Entries that prove GitHub refused the request itself, so no pull request exists. */
const refusal: fc.Arbitrary<Entry> = fc.oneof(
  fc.tuple(branch, branch).map(([base, head]) => ({
    resource: "PullRequest",
    code: "custom",
    message: `No commits between ${base} and ${head}`,
  })),
  fc.record({
    resource: fc.constant("PullRequest"),
    code: fc.constantFrom("missing", "missing_field", "invalid"),
    field: fc.constantFrom("head", "base", "title", "body"),
  }),
);
/** Entries that say one exists already, or that Wallie cannot interpret. */
const unproven: fc.Arbitrary<Entry> = fc.oneof(
  fc.record({
    resource: fc.constant("PullRequest"),
    code: fc.constantFrom("custom", "invalid"),
    field: fc.constantFrom("head", "base"),
    message: branch.map((head) => `A pull request already exists for acme:${head}.`),
  }),
  fc.record({
    resource: fc.constant("PullRequest"),
    code: fc.constantFrom("custom", "unprocessable", "already_exists"),
    message: fc.constantFrom("Something else went wrong", "was submitted too quickly"),
  }),
  fc.record({
    resource: fc.constant("PullRequest"),
    code: fc.constant("invalid"),
    field: fc.constantFrom("reviewers", "node_id"),
  }),
  fc.record({
    resource: fc.constant("Issue"),
    code: fc.constant("invalid"),
    field: fc.constant("head"),
  }),
);

describe("pull request creation refused with HTTP 422", () => {
  // Fix: e9e5312d (#182)
  it("is a definite refusal exactly when GitHub reports Validation Failed and every errors[] entry proves one", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            { weight: 3, arbitrary: refusal.map((entry) => ({ entry, proves: true })) },
            { weight: 1, arbitrary: unproven.map((entry) => ({ entry, proves: false })) },
          ),
          { maxLength: 4 },
        ),
        fc.oneof(
          { weight: 6, arbitrary: fc.constant("Validation Failed") },
          {
            weight: 1,
            arbitrary: fc.constantFrom("No commits between main and develop", "Unprocessable"),
          },
        ),
        async (entries, message) => {
          const error = await createWith({ message, errors: entries.map(({ entry }) => entry) });
          const definite =
            message === "Validation Failed" &&
            entries.length > 0 &&
            entries.every(({ proves }) => proves);
          expect(error).toBeInstanceOf(CanonicalPrApiError);
          expect(error).toMatchObject({
            code: definite ? "pr_creation_rejected" : "pr_creation_uncertain",
            retryCreationSafe: definite,
            status: 422,
          });
        },
      ),
      { numRuns: 300 },
    );
  });
});
