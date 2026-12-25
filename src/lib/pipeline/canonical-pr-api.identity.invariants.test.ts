import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { CanonicalPrApiError, createCanonicalPrApi } from "./canonical-pr-api";

const OWN = { id: 777, full_name: "acme/app" };
const BRANCH = "wallie/session-7";
const SHA = "a".repeat(40);

type Head = "own" | "renamed" | "foreign" | "deleted";
type State = "open" | "closed" | "merged";
type Listed = { number: number; branch: string; head: Head; state: State };

const headRepos = {
  own: OWN,
  // The configured repository id under a name it no longer has.
  renamed: { id: 777, full_name: "acme/app-old" },
  foreign: { id: 999, full_name: "fork/app" },
  deleted: null,
};

const providerPr = ({ number, branch, head, state }: Listed, body = "") => ({
  number,
  html_url: `https://github.com/acme/app/pull/${number}`,
  state: state === "open" ? "open" : "closed",
  draft: false,
  body,
  merged_at: state === "merged" ? "2026-11-14T00:00:00Z" : null,
  updated_at: "2026-11-15T00:00:00Z",
  head: { ref: branch, sha: SHA, repo: headRepos[head] },
  base: { ref: "main", repo: OWN },
});

const api = (fetcher: typeof fetch) =>
  createCanonicalPrApi({
    repositoryFullName: "acme/app",
    repositoryNumericId: 777,
    branchName: BRANCH,
    baseBranch: "main",
    token: "token",
    signal: new AbortController().signal,
    fetcher,
  });

/** GitHub's paginated listing of every pull request, oldest first. */
const listing =
  (pages: Listed[][]): typeof fetch =>
  async (url) => {
    const page = Number(new URL(String(url)).searchParams.get("page"));
    return Response.json(
      (pages[page - 1] ?? []).map((pr) => providerPr(pr)),
      { headers: page < pages.length ? { link: '<https://api.github.com/x>; rel="next"' } : {} },
    );
  };

const outcome = <T>(promise: Promise<T>) =>
  promise.catch((error: unknown) => {
    if (error instanceof CanonicalPrApiError) return error.code;
    throw error;
  });

const state = fc.constantFrom<State>("open", "closed", "merged");

describe("canonical pull request identity", () => {
  // Fix: e9e5312d (#182)
  it("find returns the branch's only pull request and refuses to choose between two, in any listing", async () => {
    const own = fc.record({
      number: fc.integer({ min: 1, max: 6 }),
      branch: fc.constant(BRANCH),
      head: fc.constant<Head>("own"),
      state,
    });
    const other = fc.record({
      number: fc.integer({ min: 7, max: 99 }),
      branch: fc.constantFrom(BRANCH, `${BRANCH}-2`, "main"),
      head: fc.constantFrom<Head>("own", "renamed", "foreign", "deleted"),
      state,
    });
    // An own pull request's state is fixed by its number, as one listing would report it.
    const pages = fc
      .tuple(
        fc.uniqueArray(own, { maxLength: 3, selector: (pr) => pr.number }),
        fc.uniqueArray(other, { maxLength: 3, selector: (pr) => pr.number }),
        fc.array(fc.nat(100), { minLength: 6, maxLength: 6 }),
        fc.integer({ min: 1, max: 3 }),
      )
      .map(([mine, others, order, count]) => {
        const all = [...mine, ...others]
          .map((pr, index) => ({ pr, rank: order[index]! }))
          .sort((a, b) => a.rank - b.rank)
          .map(({ pr }) => pr);
        const size = Math.max(1, Math.ceil(all.length / count));
        return Array.from({ length: count }, (_, page) =>
          all.slice(page * size, (page + 1) * size),
        );
      });
    await fc.assert(
      fc.asyncProperty(pages, async (listed) => {
        const onBranch = listed.flat().filter((pr) => pr.branch === BRANCH);
        const mine = onBranch.filter((pr) => pr.head === "own");
        const unclear = onBranch.some((pr) => pr.head === "renamed" || pr.head === "deleted");
        const found = await outcome(api(listing(listed)).find());
        if (unclear || mine.length > 1) {
          expect(["pr_multiple_matches", "pr_identity_conflict"]).toContain(found);
          if (!unclear) expect(found).toBe("pr_multiple_matches");
        } else if (mine.length === 0) {
          expect(found).toBeNull();
        } else {
          expect(found).toMatchObject({ number: mine[0]!.number, state: mine[0]!.state });
        }
      }),
      { numRuns: 250 },
    );
  });

  // Fix: ca5eb529 (#700)
  it("an accepted pull request carries a head commit exactly when its head repository is still the configured one", async () => {
    const reads = ["get", "updateBody"] as const;
    for (const read of reads)
      for (const head of ["own", "renamed", "foreign", "deleted"] as const)
        for (const prState of ["open", "closed", "merged"] as const) {
          const pr = { number: 5, branch: BRANCH, head, state: prState };
          const client = api(async () => Response.json(providerPr(pr, "Body")));
          const result = await outcome(
            read === "get" ? client.get(5) : client.updateBody(5, "Body"),
          );
          const accepted = head === "own" || (head === "deleted" && prState !== "open");
          expect(result, `${read} ${head} ${prState}`).toEqual(
            accepted
              ? expect.objectContaining({ headSha: head === "own" ? SHA : null, state: prState })
              : "pr_identity_conflict",
          );
        }
  });
});
