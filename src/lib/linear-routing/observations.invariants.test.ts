import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchLinearStateObservations, LinearRateLimitedError } from "./observations";

const STAMP = "2026-10-02T00:00:00Z";

type Issue = { key: string; id: string; state: string; olderPages: number };
type Answer =
  | { limited: false }
  | { limited: true; by: "status" | "GraphQL error"; retryAfter: string | null };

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
    const answer = answers[requests.length];
    requests.push(variables);
    if (answer?.limited) {
      return new Response(
        JSON.stringify({ errors: [{ message: "slow", extensions: { code: "RATELIMITED" } }] }),
        {
          status: answer.by === "status" ? 429 : 200,
          headers: answer.retryAfter === null ? {} : { "Retry-After": answer.retryAfter },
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

const limited = fc.record({
  limited: fc.constant(true as const),
  by: fc.constantFrom("status" as const, "GraphQL error" as const),
  retryAfter: fc.constantFrom(null, "", "soon", "-5", "0", "1", "7", "30", "31", "86400"),
});

/** The documented wait: Retry-After seconds, capped at 30, or one second without a usable value. */
const waitFor = (retryAfter: string | null) =>
  ({ "1": 1_000, "7": 7_000, "30": 30_000, "31": 30_000, "86400": 30_000 })[retryAfter ?? ""] ??
  1_000;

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
  it("a rate-limited request is repeated at most once, after the wait Linear asked for, and then nothing more is sent", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.nat(2), { minLength: 1, maxLength: 4 }),
        fc.array(
          fc.oneof(
            { weight: 1, arbitrary: limited },
            { weight: 1, arbitrary: fc.constant<Answer>({ limited: false }) },
          ),
          { minLength: 1, maxLength: 8 },
        ),
        fc.boolean(),
        async (olderPages, answers, canWait) => {
          const issues = issuesOf(olderPages);
          const server = linearServer(issues, answers);
          vi.stubGlobal("fetch", server.fetch);
          const events: string[] = [];
          const sleep = async (ms: number) => {
            events.push(`after ${server.requests.length} requests wait ${ms}`);
          };

          // Replay the answers: each needed request tolerates one limited answer when it can wait.
          const expected: string[] = [];
          let sent = 0;
          let gaveUp = false;
          const needed = 1 + olderPages.reduce((total, count) => total + count, 0);
          for (let request = 0; request < needed && !gaveUp; request += 1) {
            for (let attempt = 0; ; attempt += 1) {
              const answer = answers[sent];
              sent += 1;
              if (!answer?.limited) break;
              if (!canWait || attempt === 1) {
                gaveUp = true;
                break;
              }
              expected.push(`after ${sent} requests wait ${waitFor(answer.retryAfter)}`);
            }
          }

          const outcome = await fetchLinearStateObservations(
            "key",
            issues.map((issue) => issue.key),
            canWait ? sleep : undefined,
          ).then(
            () => "observed",
            (error: unknown) =>
              error instanceof LinearRateLimitedError ? "rate limited" : String(error),
          );

          expect(outcome).toBe(gaveUp ? "rate limited" : "observed");
          expect(events).toEqual(expected);
          expect(server.requests).toHaveLength(sent);
        },
      ),
      { numRuns: 200 },
    );
  });
});
