import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import type { DeliveryRequirements } from "@/lib/delivery-policy/contracts";
import { decideReviewReadyHold, type ReviewReadyBlocker } from "@/lib/pipeline/review-ready";

import { collectPrVerification } from "./pr-verification-api";

const head = "a".repeat(40);
const base = "b".repeat(40);
const branch = "wallie/sessions/session/epoch";
const repository = { id: 777, full_name: "acme/app" };
const appId = 123;
const done = { hasNextPage: false, endCursor: null };

afterEach(() => {
  vi.unstubAllGlobals();
});

const permission = fc.constantFrom("read", "write");
const permissions = fc.record({
  // The collector refuses to run without these four, so nothing can be released.
  contents: permission,
  checks: permission,
  statuses: permission,
  pull_requests: permission,
  // Everything GitHub can answer that does not grant reading Administration.
  administration: fc.constantFrom(undefined, "none"),
  actions: fc.option(permission, { nil: undefined }),
  members: fc.option(permission, { nil: undefined }),
});
type RequiredCheck = { requiredBy: "classic rule" | "policy" | "ruleset"; state: string };
const requiredCheck = (states: string[]) =>
  fc.record<RequiredCheck>({
    requiredBy: fc.constantFrom("classic rule", "ruleset", "policy"),
    state: fc.constantFrom(...states),
  });
const pull = fc.record({
  permissions,
  running: requiredCheck(["queued", "in_progress", "waiting", "not reported"]),
  others: fc.array(requiredCheck(["success", "failure", "in_progress", "skipped"]), {
    maxLength: 4,
  }),
  classicRule: fc.boolean(),
  mergeState: fc.constantFrom("CLEAN", "BLOCKED", "BEHIND", "UNSTABLE", "UNKNOWN"),
  anySource: fc.boolean(),
});

// Fix: 81823bcc (#1118)
it("holds a head whose required check is still running, for every permission set that can read checks but not Administration, when the branch reports its protection and its checks' sources", async () => {
  await fc.assert(
    fc.asyncProperty(pull, async (input) => {
      const required = [input.running, ...input.others].map((check, index) => ({
        ...check,
        name: `check-${index}`,
      }));
      const now = new Date().toISOString();
      const names = (source: RequiredCheck["requiredBy"]) =>
        required.filter((check) => check.requiredBy === source).map((check) => check.name);
      const classic = names("classic rule");
      const pr = {
        number: 42,
        html_url: "https://github.com/acme/app/pull/42",
        state: "open",
        draft: false,
        merged_at: null,
        mergeable: true,
        mergeable_state: "clean",
        updated_at: now,
        head: { ref: branch, sha: head, repo: repository },
        base: { ref: "main", sha: base, repo: repository },
      };
      const checkRuns = required
        .filter((check) => check.state !== "not reported")
        .map((check, index) => {
          const running = ["queued", "in_progress", "waiting"].includes(check.state);
          return {
            id: index + 1,
            name: check.name,
            head_sha: head,
            status: running ? check.state : "completed",
            conclusion: running ? null : check.state,
            completed_at: running ? null : now,
            app: { id: appId, slug: "acme-ci" },
            check_suite: { id: 1 },
          };
        });
      const routes: Record<string, unknown> = {
        "/graphql": {
          data: {
            repository: {
              databaseId: 777,
              nameWithOwner: "acme/app",
              pullRequest: {
                number: 42,
                headRefOid: head,
                baseRefOid: base,
                isDraft: false,
                state: "OPEN",
                reviewDecision: null,
                mergeable: "MERGEABLE",
                mergeStateStatus: input.mergeState,
                baseRef: { name: "main" },
                potentialMergeCommit: null,
                latestOpinionatedReviews: { nodes: [], pageInfo: done },
                reviewThreads: { nodes: [], pageInfo: done },
              },
            },
          },
        },
        "/pulls/42": pr,
        "/rules/branches/main": [
          {
            type: "required_status_checks",
            parameters: {
              strict_required_status_checks_policy: false,
              required_status_checks: names("ruleset").map((context) => ({
                context,
                integration_id: appId,
              })),
            },
          },
        ],
        "/branches/main": {
          name: "main",
          protection: {
            enabled: input.classicRule || classic.length > 0,
            required_status_checks: classic.length
              ? {
                  contexts: classic,
                  checks: classic.map((context) => ({
                    context,
                    app_id: input.anySource ? -1 : appId,
                  })),
                }
              : null,
          },
        },
        [`/commits/${head}/check-runs`]: { total_count: checkRuns.length, check_runs: checkRuns },
        [`/commits/${head}/statuses`]: [],
        "/actions/runs": { total_count: 0, workflow_runs: [] },
      };
      vi.stubGlobal("fetch", async (url: string) => {
        const answer = routes[new URL(url).pathname.replace("/repos/acme/app", "")];
        return answer ? Response.json(answer) : new Response(null, { status: 403 });
      });
      const requirements: DeliveryRequirements = {
        version: 1,
        deliveryMode: "code",
        requiredChecks: names("policy"),
        minimumApprovals: 0,
        requireCodeOwnerReview: false,
        requireResolvedThreads: false,
        requiredEvidence: [],
        freshnessSeconds: 3600,
        requireArtifactApprovalForDelivery: true,
      };

      const { payload } = await collectPrVerification({
        token: "token",
        repositoryFullName: "acme/app",
        repositoryNumericId: 777,
        prNumber: 42,
        branchName: branch,
        baseBranch: "main",
        signal: new AbortController().signal,
        requirements,
        installationPermissions: Object.fromEntries(
          Object.entries(input.permissions).flatMap(([name, level]) =>
            level === undefined ? [] : [[name, level]],
          ),
        ),
      });

      const blockers = payload.blockers as ReviewReadyBlocker[];
      const decision = decideReviewReadyHold({
        state: payload.checks === "passed" ? "review_ready" : "checking",
        blockers,
      });
      // Released early, the session would open for review while CI still runs.
      expect(decision.decision, JSON.stringify(blockers)).toBe("hold");
    }),
    { numRuns: 100 },
  );
});
