import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchLinearStateObservations, LinearRateLimitedError } from "./observations";

const STAMP = "2026-10-02T00:00:00Z";

type Issue = { key: string; id: string; state: string; olderPages: number };
type Answer = "issues" | "limited by status" | "limited by GraphQL error";

/** Linear's side of the conversation: issues with paged state history, and a rate limiter. */
function linearServer(issues: Issue[], answers: Answer[] = []) {
  const requests: Record<string, string>[] = [];
  const page = (issue: Issue, after?: string) => {
    const index = after ? Number(after) : 0;
    const last = index === issue.olderPages;
    return {
      id: issue.id,
      updatedAt: STAMP,
      state: { id: issue.state, name: issue.state },
      team: null,
      project: null,
      stateHistory: {
        nodes: [
          {
            id: `span-${issue.key}-${index}`,
            stateId: issue.state,
            startedAt: STAMP,
            endedAt: last ? null : STAMP,
          },
        ],
        pageInfo: { hasNextPage: !last, endCursor: last ? null : String(index + 1) },
      },
    };
  };
  const find = (id: string) => issues.find((issue) => issue.key === id || issue.id === id);
  const fetch = async (_url: string, init: { body: string }) => {
    const { query, variables } = JSON.parse(init.body) as {
      query: string;
      variables: Record<string, string>;
    };
    const answer = answers[requests.length] ?? "issues";
    requests.push(variables);
    if (answer !== "issues") {
      return new Response(
        JSON.stringify({ errors: [{ message: "slow", extensions: { code: "RATELIMITED" } }] }),
        {
          status: answer === "limited by status" ? 429 : 200,
          headers: { "Retry-After": "1" },
        },
      );
    }
    const data: Record<string, unknown> = {};
    for (const [, alias, variable] of query.matchAll(/(\w+)\s*:\s*issue\(id: \$(\w+)\)/g)) {
      const issue = find(variables[variable!]!);
      data[alias!] = issue ? page(issue) : null;
    }
    if (variables.id !== undefined) data.issue = page(find(variables.id)!, variables.after);
    return Response.json({ data });
  };
  return { fetch, requests };
}

const issuesOf = (olderPages: number[]): Issue[] =>
  olderPages.map((count, index) => ({
    key: `ENG-${index}`,
    id: `66310000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    state: `state-${index % 3}`,
    olderPages: count,
  }));

describe("Linear observation request invariants", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Fix: 8cf0e217 (#41)
  it("observing a list of issues costs one request, plus one per older history page an issue needs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof({ weight: 5, arbitrary: fc.constant(0) }, { weight: 1, arbitrary: fc.nat(3) }),
          { minLength: 2, maxLength: 50 },
        ),
        fc.subarray(["GONE-1", "GONE-2"]),
        async (olderPages, deleted) => {
          const issues = issuesOf(olderPages);
          const server = linearServer(issues);
          vi.stubGlobal("fetch", server.fetch);

          const observed = await fetchLinearStateObservations("key", [
            ...deleted,
            ...issues.map((issue) => issue.key),
          ]);

          expect(
            [...observed].map(([key, value]) => [key, value.statusName, value.spanId]),
          ).toEqual(
            issues.map((issue) => [
              issue.key,
              issue.state,
              `span-${issue.key}-${issue.olderPages}`,
            ]),
          );
          expect(server.requests).toHaveLength(
            1 + olderPages.reduce((total, count) => total + count, 0),
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: 8cf0e217 (#41)
  it("a rate-limited request is not repeated, and nothing more is sent", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.nat(2), { minLength: 1, maxLength: 4 }),
        fc.array(
          fc.constantFrom<Answer>("issues", "limited by status", "limited by GraphQL error"),
          { maxLength: 8 },
        ),
        async (olderPages, answers) => {
          const issues = issuesOf(olderPages);
          const server = linearServer(issues, answers);
          vi.stubGlobal("fetch", server.fetch);

          const outcome = await fetchLinearStateObservations(
            "key",
            issues.map((issue) => issue.key),
          ).then(
            () => "observed",
            (error: unknown) =>
              error instanceof LinearRateLimitedError ? "rate limited" : String(error),
          );

          const needed = 1 + olderPages.reduce((total, count) => total + count, 0);
          const refused = answers.slice(0, needed).findIndex((answer) => answer !== "issues");
          expect(outcome).toBe(refused < 0 ? "observed" : "rate limited");
          expect(server.requests).toHaveLength(refused < 0 ? needed : refused + 1);
        },
      ),
      { numRuns: 200 },
    );
  });
});
