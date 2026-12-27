import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeliveryRequirements } from "@/lib/delivery-policy/contracts";

import { collectPrVerification, summarizeAllChecks } from "./pr-verification-api";

const head = "a".repeat(40);
const base = "b".repeat(40);
const mergeSha = "c".repeat(40);
const now = "2026-11-06T12:00:00Z";
const repository = { id: 777, full_name: "acme/app" };
const branch = "wallie/sessions/session/epoch";
const requirements: DeliveryRequirements = {
  version: 1,
  deliveryMode: "code",
  requiredChecks: ["ci"],
  minimumApprovals: 0,
  requireCodeOwnerReview: false,
  requireResolvedThreads: true,
  requiredEvidence: [],
  freshnessSeconds: 3600,
  requireArtifactApprovalForDelivery: true,
};

function pr() {
  return {
    number: 42,
    html_url: "https://github.com/acme/app/pull/42",
    state: "open",
    draft: false,
    merged_at: null as string | null,
    mergeable: true as boolean | null,
    mergeable_state: "clean",
    updated_at: now,
    head: { ref: branch, sha: head, repo: { ...repository } as typeof repository | null },
    base: { ref: "main", sha: base, repo: { ...repository } },
  };
}
function check(overrides = {}) {
  return {
    id: 10,
    name: "ci",
    head_sha: head,
    status: "completed",
    conclusion: "success",
    completed_at: now,
    app: { id: 123, slug: "acme-ci" },
    check_suite: { id: 1 },
    ...overrides,
  };
}
const done = { hasNextPage: false, endCursor: null };
function graph() {
  return {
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
          reviewDecision: null as "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null,
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          baseRef: { name: "main", branchProtectionRule: null as { id: string } | null },
          potentialMergeCommit: null as {
            oid: string;
            parents: { nodes: { oid: string }[]; pageInfo: typeof done };
          } | null,
          latestOpinionatedReviews: {
            nodes: [] as ReturnType<typeof review>[],
            pageInfo: { ...done } as { hasNextPage: boolean; endCursor: string | null },
          },
          reviewThreads: {
            nodes: [] as { id: string; isResolved: boolean; isOutdated: boolean }[],
            pageInfo: { ...done } as { hasNextPage: boolean; endCursor: string | null },
          },
        },
      },
    },
  };
}
function review(overrides = {}) {
  return {
    id: "review-1",
    state: "APPROVED",
    author: { login: "reviewer" },
    authorCanPushToRepository: true,
    commit: { oid: head },
    ...overrides,
  };
}
function setup() {
  const controller = new AbortController();
  const input = {
    token: "private-app-token",
    repositoryFullName: "acme/app",
    repositoryNumericId: 777,
    prNumber: 42,
    branchName: branch,
    baseBranch: "main",
    signal: controller.signal,
    requirements: { ...requirements },
    installationPermissions: {
      contents: "read",
      checks: "read",
      statuses: "read",
      pull_requests: "read",
      administration: "read",
      actions: "read",
    } as Record<string, string>,
  };
  const pulls = [pr(), pr()];
  const graphs = [graph()];
  const routes = new Map<string, unknown>([
    ["/rules/branches/main", []],
    ["/branches/main/protection", new Response(null, { status: 404 })],
    [`/commits/${head}/check-runs`, { check_runs: [check()] }],
    [`/commits/${head}/statuses`, []],
    [
      "/actions/runs",
      { workflow_runs: [{ id: 100, check_suite_id: 1, head_sha: head, event: "pull_request" }] },
    ],
  ]);
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    const parsed = new URL(String(url));
    let value: unknown;
    if (parsed.pathname === "/graphql") {
      value = graphs.shift();
    } else if (parsed.pathname === "/repos/acme/app/pulls/42") value = pulls.shift();
    else value = routes.get(parsed.pathname.replace("/repos/acme/app", ""));
    if (value instanceof Error) throw value;
    if (typeof value === "function") value = value(parsed, options);
    if (value === undefined) throw new Error("Unexpected request");
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      !(value instanceof Response)
    ) {
      let fixture: Record<string, unknown> = { ...value };
      if ("check_runs" in fixture && !("total_count" in fixture))
        fixture = { ...fixture, total_count: (fixture.check_runs as unknown[]).length };
      else if ("workflow_runs" in fixture && !("total_count" in fixture))
        fixture = { ...fixture, total_count: (fixture.workflow_runs as unknown[]).length };
      if (parsed.pathname.endsWith("/protection") && !("url" in fixture))
        fixture = {
          ...fixture,
          url: "https://api.github.com/repos/acme/app/branches/main/protection",
        };
      value = fixture;
    }
    return value instanceof Response ? value : Response.json(value);
  });
  vi.stubGlobal("fetch", fetch);
  return {
    input,
    pulls,
    graphs,
    routes,
    fetch,
    controller,
    collect: () => collectPrVerification(input),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("collects exact scoped current evidence without exposing a readiness decision or performing GitHub mutations", async () => {
  const { collect, fetch } = setup();
  const result = await collect();
  expect(result).toMatchObject({
    headSha: head,
    baseSha: base,
    state: "open",
    draft: false,
    payload: {
      githubAccess: "available",
      checks: "passed",
      reviews: "passed",
      threads: "passed",
      mergeability: "passed",
      protection: "verified",
      blockers: [],
    },
  });
  expect(result.payload).not.toHaveProperty("ready");
  for (const [url, options] of fetch.mock.calls) {
    expect(new URL(String(url)).origin).toBe("https://api.github.com");
    expect(options).toMatchObject({
      redirect: "manual",
      headers: { Authorization: "Bearer private-app-token" },
      signal: expect.any(AbortSignal),
    });
    expect(options?.method).toBe(String(url).endsWith("graphql") ? "POST" : "GET");
  }
  expect(
    fetch.mock.calls.some(([url]) => String(url).includes(`/commits/${head}/check-runs`)),
  ).toBe(true);
});

it.each(["success", "neutral", "skipped"])(
  "allows GitHub's completed %s conclusion",
  async (conclusion) => {
    const { collect, routes } = setup();
    routes.set(`/commits/${head}/check-runs`, { check_runs: [check({ conclusion })] });
    expect((await collect()).payload.checks).toBe("passed");
  },
);

it.each([
  { status: "in_progress", conclusion: null, expected: "checking" },
  { status: "completed", conclusion: "failure", expected: "blocked" },
  { status: "completed", conclusion: "cancelled", expected: "blocked" },
  { status: "completed", conclusion: "timed_out", expected: "blocked" },
  { status: "completed", conclusion: "action_required", expected: "blocked" },
  { status: "completed", conclusion: "new_unknown_conclusion", expected: "blocked" },
])(
  "does not pass incomplete or unsuccessful check $conclusion/$status",
  async ({ expected, ...overrides }) => {
    const { collect, routes } = setup();
    routes.set(`/commits/${head}/check-runs`, { check_runs: [check(overrides)] });
    expect((await collect()).payload.checks).toBe(expected);
  },
);

it("summarizes every head check, status, and workflow run for review-ready", async () => {
  // The E2E workflow run is read although no check came from GitHub Actions.
  const { collect, routes } = setup();
  routes.set(`/commits/${head}/check-runs`, {
    check_runs: [check(), check({ id: 11, name: "lint", conclusion: "failure" })],
  });
  routes.set(`/commits/${head}/statuses`, [
    { id: 1, context: "preview", state: "pending", updated_at: now },
  ]);
  routes.set("/actions/runs", {
    workflow_runs: [
      {
        id: 100,
        check_suite_id: 1,
        head_sha: head,
        event: "pull_request",
        name: "E2E",
        status: "queued",
        conclusion: null,
      },
    ],
  });
  const { payload } = await collect();
  // Required checks alone still pass: ready semantics are unchanged.
  expect(payload.checks).toBe("passed");
  expect(payload.allChecks).toEqual({
    version: 1,
    sha: head,
    outcome: "blocked",
    total: 4,
    pending: [
      { kind: "status", name: "preview" },
      { kind: "workflow_run", name: "E2E" },
    ],
    failed: [{ kind: "check_run", name: "lint", conclusion: "failure" }],
    truncated: false,
  });
});

it("summarizes an all-green head as passed and an empty head as checking", async () => {
  const green = setup();
  green.routes.set("/actions/runs", { workflow_runs: [] });
  expect((await green.collect()).payload.allChecks).toMatchObject({
    outcome: "passed",
    total: 1,
    pending: [],
    failed: [],
  });
  vi.unstubAllGlobals();
  const empty = setup();
  empty.routes.set(`/commits/${head}/check-runs`, { check_runs: [] });
  empty.routes.set("/actions/runs", { workflow_runs: [] });
  expect((await empty.collect()).payload.allChecks).toMatchObject({
    outcome: "checking",
    total: 0,
  });
});

it.each([
  { status: "completed", conclusion: "success", outcome: "passed" },
  { status: "completed", conclusion: "neutral", outcome: "passed" },
  { status: "completed", conclusion: "skipped", outcome: "passed" },
  { status: "queued", conclusion: null, outcome: "checking" },
  { status: "in_progress", conclusion: null, outcome: "checking" },
  { status: "completed", conclusion: "failure", outcome: "blocked" },
  { status: "completed", conclusion: "cancelled", outcome: "blocked" },
  { status: "completed", conclusion: "timed_out", outcome: "blocked" },
  { status: "completed", conclusion: "action_required", outcome: "blocked" },
  { status: "completed", conclusion: "stale", outcome: "blocked" },
])("classifies any check $status/$conclusion as $outcome", ({ status, conclusion, outcome }) => {
  const summary = summarizeAllChecks({
    sha: head,
    checkRuns: [{ name: "any", status, conclusion }],
    statuses: [],
    workflows: [],
  });
  expect(summary.outcome).toBe(outcome);
});

it.each([
  { state: "success", outcome: "passed" },
  { state: "pending", outcome: "checking" },
  { state: "failure", outcome: "blocked" },
  { state: "error", outcome: "blocked" },
])("classifies any commit status $state as $outcome", ({ state, outcome }) => {
  expect(
    summarizeAllChecks({
      sha: head,
      checkRuns: [],
      statuses: [{ context: "any", state }],
      workflows: [],
    }).outcome,
  ).toBe(outcome);
});

it("counts only the latest run of each workflow and bounds the item lists", () => {
  const superseded = summarizeAllChecks({
    sha: head,
    checkRuns: [],
    statuses: [],
    workflows: [
      {
        id: 1,
        workflow_id: 7,
        event: "pull_request",
        name: "CI",
        status: "completed",
        conclusion: "cancelled",
      },
      {
        id: 2,
        workflow_id: 7,
        event: "pull_request",
        name: "CI",
        status: "completed",
        conclusion: "success",
      },
      // Runs without a status (legacy observations) are not counted.
      { id: 3, name: "Legacy" },
    ],
  });
  expect(superseded).toMatchObject({ outcome: "passed", total: 1, failed: [] });

  // Two workflow files that share a display name are different workflows: a
  // queued run of one is not superseded by a newer passing run of the other.
  const sameName = summarizeAllChecks({
    sha: head,
    checkRuns: [],
    statuses: [],
    workflows: [
      { id: 1, workflow_id: 7, event: "pull_request", name: "CI", status: "queued" },
      {
        id: 2,
        workflow_id: 8,
        event: "pull_request",
        name: "CI",
        status: "completed",
        conclusion: "success",
      },
    ],
  });
  expect(sameName).toMatchObject({
    outcome: "checking",
    total: 2,
    pending: [{ kind: "workflow_run", name: "CI" }],
  });

  // The same workflow started by two events runs twice; both runs count.
  const twoEvents = summarizeAllChecks({
    sha: head,
    checkRuns: [],
    statuses: [],
    workflows: [
      { id: 1, workflow_id: 7, event: "pull_request", name: "CI", status: "in_progress" },
      {
        id: 2,
        workflow_id: 7,
        event: "push",
        name: "CI",
        status: "completed",
        conclusion: "success",
      },
    ],
  });
  expect(twoEvents).toMatchObject({ outcome: "checking", total: 2 });

  // Without a workflow id nothing proves two runs are the same workflow.
  const unidentified = summarizeAllChecks({
    sha: head,
    checkRuns: [],
    statuses: [],
    workflows: [
      { id: 1, name: "CI", status: "queued" },
      { id: 2, name: "CI", status: "completed", conclusion: "success" },
    ],
  });
  expect(unidentified).toMatchObject({ outcome: "checking", total: 2 });

  const many = summarizeAllChecks({
    sha: head,
    checkRuns: Array.from({ length: 150 }, (_, index) => ({
      name: `check-${index}`,
      status: "queued",
      conclusion: null,
    })),
    statuses: [],
    workflows: [],
  });
  expect(many).toMatchObject({ outcome: "checking", total: 150, truncated: true });
  expect(many.pending).toHaveLength(100);
});

it("does not vacuously pass empty check lists even when the configured required list is deliberately empty", async () => {
  const { collect, input, routes } = setup();
  input.requirements.requiredChecks = [];
  routes.set(`/commits/${head}/check-runs`, { check_runs: [] });
  expect((await collect()).payload).toMatchObject({
    checks: "unknown",
    blockers: [{ code: "github_checks_empty" }],
  });
});

it("reports missing named checks as checking", async () => {
  const { collect, input } = setup();
  input.requirements.requiredChecks = ["absent"];
  expect((await collect()).payload).toMatchObject({
    checks: "checking",
    blockers: [{ code: "github_required_check_missing", requirement: "absent" }],
  });
});

it("uses the latest rerun for each name and source App regardless of response ordering", async () => {
  const { collect, routes } = setup();
  routes.set(`/commits/${head}/check-runs`, {
    check_runs: [check({ id: 30, conclusion: "failure" }), check({ id: 20 }), check({ id: 10 })],
  });
  expect((await collect()).payload.checks).toBe("blocked");
});

it("requires a status and check with the same name to both pass", async () => {
  const { collect, routes } = setup();
  routes.set(`/commits/${head}/statuses`, [
    { id: 20, context: "ci", state: "failure", updated_at: now },
    { id: 10, context: "ci", state: "success", updated_at: now },
  ]);
  expect((await collect()).payload.checks).toBe("blocked");
});

it("allows successful same-name check and status when the requirement permits any source", async () => {
  const { collect, routes } = setup();
  routes.set(`/commits/${head}/statuses`, [
    { id: 20, context: "ci", state: "success", updated_at: now },
  ]);
  expect((await collect()).payload.checks).toBe("passed");
});

it("rejects old-head check runs returned from the exact current-head endpoint", async () => {
  const { collect, routes } = setup();
  routes.set(`/commits/${head}/check-runs`, { check_runs: [check({ head_sha: "d".repeat(40) })] });
  await expect(collect()).rejects.toMatchObject({ code: "github_identity_mismatch" });
});

it("does not pass check receipts more than seven days old", async () => {
  const { collect, routes } = setup();
  routes.set(`/commits/${head}/check-runs`, {
    check_runs: [check({ completed_at: "2026-10-01T12:00:00Z" })],
  });
  expect((await collect()).payload.checks).toBe("unknown");
});

it.each([123, 987])("matches ruleset required check App identity %i", async (integrationId) => {
  const { collect, routes } = setup();
  routes.set("/rules/branches/main", [
    {
      type: "required_status_checks",
      ruleset_id: 5,
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [{ context: "ci", integration_id: integrationId }],
      },
    },
  ]);
  expect((await collect()).payload.checks).toBe(integrationId === 123 ? "passed" : "checking");
});

it("a successful legacy status cannot impersonate a source-pinned required App check", async () => {
  const { collect, routes } = setup();
  routes.set("/rules/branches/main", [
    {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [{ context: "ci", integration_id: 987 }],
      },
    },
  ]);
  routes.set(`/commits/${head}/statuses`, [
    { id: 1, context: "ci", state: "success", updated_at: now },
  ]);
  expect((await collect()).payload).toMatchObject({
    checks: "unknown",
    blockers: expect.arrayContaining([
      { code: "github_required_check_missing", requirement: "ci" },
      { code: "github_required_status_source_unknown", requirement: "ci" },
    ]),
  });
});

it.each([
  { source: "ruleset", creator: { id: 999, login: "unexpected-source" } },
  { source: "ruleset", creator: { id: 123, login: "acme-ci[bot]" } },
  { source: "branch_protection", creator: { id: 999, login: "unexpected-source" } },
  { source: "branch_protection", creator: { id: 123, login: "acme-ci[bot]" } },
])(
  "does not let a matching App check attest a $source legacy status from $creator.login",
  async ({ source, creator }) => {
    const { collect, graphs, routes } = setup();
    if (source === "ruleset") {
      routes.set("/rules/branches/main", [
        {
          type: "required_status_checks",
          parameters: {
            strict_required_status_checks_policy: false,
            required_status_checks: [{ context: "ci", integration_id: 123 }],
          },
        },
      ]);
    } else {
      graphs[0].data.repository.pullRequest.baseRef.branchProtectionRule = { id: "classic-rule" };
      routes.set("/branches/main/protection", {
        required_status_checks: {
          strict: false,
          contexts: ["ci"],
          checks: [{ context: "ci", app_id: 123 }],
        },
      });
    }
    routes.set(`/commits/${head}/statuses`, [
      { id: 20, context: "ci", state: "success", updated_at: now, creator },
    ]);
    expect((await collect()).payload).toMatchObject({
      checks: "unknown",
      blockers: [{ code: "github_required_status_source_unknown", requirement: "ci" }],
    });
  },
);

it("verifies classic required-check App IDs and records unsupported repository policies", async () => {
  const { collect, graphs, routes } = setup();
  graphs[0].data.repository.pullRequest.baseRef.branchProtectionRule = { id: "classic-rule" };
  routes.set("/branches/main/protection", {
    required_status_checks: {
      strict: true,
      contexts: ["ci"],
      checks: [{ context: "ci", app_id: 123 }],
    },
  });
  expect((await collect()).payload).toMatchObject({
    checks: "passed",
    requiredChecks: [
      { context: "ci", appId: null, source: "policy" },
      { context: "ci", appId: 123, source: "branch_protection" },
    ],
  });
});

it("classic contexts without verified source identities remain explicitly unknown", async () => {
  const { collect, graphs, routes } = setup();
  graphs[0].data.repository.pullRequest.baseRef.branchProtectionRule = { id: "classic-rule" };
  routes.set("/branches/main/protection", {
    required_status_checks: { strict: false, contexts: ["ci"] },
  });
  expect((await collect()).payload).toMatchObject({
    protection: "unknown",
    checks: "unknown",
    blockers: [{ code: "github_required_check_source_unknown", requirement: "ci" }],
  });
});

function branchSummary(requiredStatusChecks?: object) {
  return {
    name: "main",
    protection: {
      enabled: Boolean(requiredStatusChecks),
      required_status_checks: requiredStatusChecks ?? {
        enforcement_level: "off",
        contexts: [],
        checks: [],
      },
    },
  };
}

it("verifies a branch without classic protection without Administration access", async () => {
  const { collect, input, routes, fetch } = setup();
  delete input.installationPermissions.administration;
  routes.set("/branches/main", branchSummary());
  expect((await collect()).payload).toMatchObject({
    protection: "verified",
    checks: "passed",
    blockers: [],
  });
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/protection"))).toBe(false);
  const graphRequest = fetch.mock.calls.find(([url]) => String(url).endsWith("/graphql"));
  expect(JSON.parse(String(graphRequest?.[1]?.body)).variables.readProtection).toBe(false);
});

it("reads a classic rule's required checks from the branch without Administration access", async () => {
  const { collect, input, routes } = setup();
  delete input.installationPermissions.administration;
  routes.set(
    "/branches/main",
    branchSummary({
      enforcement_level: "non_admins",
      contexts: ["ci", "deploy"],
      checks: [
        { context: "ci", app_id: 123 },
        { context: "deploy", app_id: -1 },
      ],
    }),
  );
  expect((await collect()).payload).toMatchObject({
    protection: "verified",
    checks: "checking",
    requiredChecks: [
      { context: "ci", appId: null, source: "policy" },
      { context: "ci", appId: 123, source: "branch_protection" },
      { context: "deploy", appId: null, source: "branch_protection" },
    ],
    blockers: [{ code: "github_required_check_missing", requirement: "deploy" }],
  });
});

it("keeps a classic context without a source identity unknown without Administration access", async () => {
  const { collect, input, routes } = setup();
  delete input.installationPermissions.administration;
  routes.set("/branches/main", branchSummary({ enforcement_level: "everyone", contexts: ["ci"] }));
  expect((await collect()).payload).toMatchObject({
    protection: "unknown",
    checks: "unknown",
    blockers: [{ code: "github_required_check_source_unknown", requirement: "ci" }],
  });
});

it("requires a base update when GitHub reports the branch behind under an unreadable classic rule", async () => {
  const { collect, input, routes, graphs } = setup();
  delete input.installationPermissions.administration;
  routes.set(
    "/branches/main",
    branchSummary({ enforcement_level: "everyone", contexts: [], checks: [] }),
  );
  graphs[0].data.repository.pullRequest.mergeStateStatus = "BEHIND";
  expect((await collect()).payload).toMatchObject({
    mergeability: "blocked",
    blockers: [{ code: "github_base_update_required" }],
  });
});

it("leaves protection unknown when the branch does not report it", async () => {
  const { collect, input, routes } = setup();
  delete input.installationPermissions.administration;
  routes.set("/branches/main", { name: "main" });
  expect((await collect()).payload).toMatchObject({
    protection: "unknown",
    checks: "unknown",
    blockers: [{ code: "github_branch_protection_unavailable" }],
  });
});

it("rejects a branch summary for another branch", async () => {
  const { collect, input, routes } = setup();
  delete input.installationPermissions.administration;
  routes.set("/branches/main", { ...branchSummary(), name: "other" });
  await expect(collect()).rejects.toMatchObject({ code: "github_identity_mismatch" });
});

it("a protection 404 cannot erase a known applicable classic rule", async () => {
  const { collect, graphs } = setup();
  graphs[0].data.repository.pullRequest.baseRef.branchProtectionRule = { id: "classic-rule" };
  expect((await collect()).payload).toMatchObject({
    protection: "unknown",
    blockers: [{ code: "github_branch_protection_unavailable" }],
  });
});

it("unknown active rules are explicit, nonpassing policy", async () => {
  const { collect, routes } = setup();
  routes.set("/rules/branches/main", [{ type: "merge_queue", parameters: {} }]);
  expect((await collect()).payload).toMatchObject({
    protection: "unknown",
    checks: "unknown",
    blockers: [{ code: "github_rule_unsupported", requirement: "merge_queue" }],
  });
});

it.each(["head", "base", "draft", "updated", "mergeability"])(
  "rejects a PR %s change during collection",
  async (change) => {
    const { collect, pulls } = setup();
    if (change === "head") pulls[1].head.sha = "e".repeat(40);
    if (change === "base") pulls[1].base.sha = "e".repeat(40);
    if (change === "draft") pulls[1].draft = true;
    if (change === "updated") pulls[1].updated_at = "2026-11-06T12:01:00Z";
    if (change === "mergeability") pulls[1].mergeable = false;
    await expect(collect()).rejects.toMatchObject({ code: "github_changed_during_refresh" });
  },
);

it.each(["repo", "number", "base", "url", "headrepo"])(
  "rejects a mismatching canonical %s identity",
  async (change) => {
    const { collect, pulls } = setup();
    if (change === "repo") pulls[0].base.repo.id = 888;
    if (change === "number") pulls[0].number = 43;
    if (change === "base") pulls[0].base.ref = "wrong-base";
    if (change === "url") pulls[0].html_url = "https://evil.example/acme/app/pull/42";
    if (change === "headrepo") pulls[0].head.repo = { id: 777, full_name: "other/app" };
    await expect(collect()).rejects.toMatchObject({ code: "github_identity_mismatch" });
  },
);

it("counts only verified writers' current-head approvals and does not infer code-owner approval", async () => {
  const { collect, input, graphs } = setup();
  input.requirements = { ...requirements, minimumApprovals: 1, requireCodeOwnerReview: true };
  graphs[0].data.repository.pullRequest.reviewDecision = "APPROVED";
  graphs[0].data.repository.pullRequest.latestOpinionatedReviews.nodes = [
    review({ commit: { oid: base } }),
    review({ id: "reader", author: { login: "reader" }, authorCanPushToRepository: false }),
  ];
  expect((await collect()).payload).toMatchObject({
    reviews: "unknown",
    reviewEvidence: { currentHeadApprovals: 0 },
  });
});

describe("when GitHub reports no review decision", () => {
  // GitHub computes a decision only when its own rules require reviews.
  it("settles a policy approval minimum from the approvals it counted", async () => {
    const { collect, graphs, input } = setup();
    input.requirements = { ...requirements, minimumApprovals: 1 };
    graphs[0].data.repository.pullRequest.latestOpinionatedReviews.nodes = [review()];
    expect((await collect()).payload).toMatchObject({ reviews: "passed", blockers: [] });
  });

  it("blocks while the policy approval minimum is not met", async () => {
    const { collect, input } = setup();
    input.requirements = { ...requirements, minimumApprovals: 1 };
    expect((await collect()).payload).toMatchObject({
      reviews: "blocked",
      blockers: [{ code: "github_approvals_required" }],
    });
  });

  it.each([
    { required_approving_review_count: 1, require_code_owner_review: false },
    { required_approving_review_count: 0, require_code_owner_review: true },
  ])("stays unproven when a GitHub rule requires reviews: %o", async (rule) => {
    const { collect, graphs, input, routes } = setup();
    input.requirements = { ...requirements, minimumApprovals: 1 };
    graphs[0].data.repository.pullRequest.latestOpinionatedReviews.nodes = [review()];
    routes.set("/rules/branches/main", [
      {
        type: "pull_request",
        parameters: {
          ...rule,
          required_review_thread_resolution: false,
          dismiss_stale_reviews_on_push: false,
          require_last_push_approval: false,
        },
      },
    ]);
    const { payload } = await collect();
    expect(payload.reviews).not.toBe("passed");
    expect(payload.blockers).toContainEqual({ code: "github_review_decision_unknown" });
  });
});

it("keeps requested changes and outdated unresolved review threads blocking", async () => {
  const { collect, graphs } = setup();
  graphs[0].data.repository.pullRequest.latestOpinionatedReviews.nodes = [
    review({ state: "CHANGES_REQUESTED" }),
  ];
  graphs[0].data.repository.pullRequest.reviewThreads.nodes = [
    { id: "thread", isResolved: false, isOutdated: true },
  ];
  expect((await collect()).payload).toMatchObject({ reviews: "blocked", threads: "blocked" });
});

it("records bounded per-thread metadata for automated-review gating, never comment text", async () => {
  const { collect, graphs, fetch, input } = setup();
  const author = (login: string, type = "Bot") => ({ __typename: type, login });
  const node = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    isResolved: false,
    isOutdated: false,
    path: "src/app.ts",
    line: 12,
    root: {
      nodes: [
        { fullDatabaseId: "100", createdAt: "2026-12-08T00:00:00Z", author: author("reviewbot") },
      ],
    },
    recent: {
      totalCount: 3,
      nodes: [
        { fullDatabaseId: "100", createdAt: "2026-12-08T00:00:00Z", author: author("reviewbot") },
        { fullDatabaseId: "101", createdAt: "2026-12-08T00:01:00Z", author: author("wallie") },
        { fullDatabaseId: "4837082885", createdAt: "2026-12-08T00:02:00Z", author: null },
      ],
    },
    ...overrides,
  });
  (graphs[0].data.repository.pullRequest.reviewThreads.nodes as unknown[]) = [
    node("bot"),
    node("person", {
      root: {
        nodes: [
          {
            fullDatabaseId: "200",
            createdAt: "2026-12-08T00:00:00Z",
            author: author("octocat", "User"),
          },
        ],
      },
    }),
    node("resolved", { isResolved: true }),
    node("no-root", { root: { nodes: [] } }),
  ];
  (input as { appSlug?: string }).appSlug = "wallie";
  const payload = (await collect()).payload as {
    reviewEvidence: { threadDetail: number; unresolvedThreads: unknown[] };
  };
  expect(payload.reviewEvidence.threadDetail).toBe(1);
  expect(payload.reviewEvidence.unresolvedThreads).toEqual([
    {
      id: "bot",
      isResolved: false,
      isOutdated: false,
      path: "src/app.ts",
      line: 12,
      root: {
        databaseId: 100,
        authorType: "Bot",
        authorLogin: "reviewbot",
        self: false,
        createdAt: "2026-12-08T00:00:00Z",
      },
      comments: [
        expect.objectContaining({ databaseId: 100, self: false }),
        expect.objectContaining({ databaseId: 101, authorType: "Bot", self: true }),
        // Review comment ids passed 32 bits; GitHub sends them as BigInt strings.
        expect.objectContaining({
          databaseId: 4837082885,
          authorType: "Other",
          authorLogin: null,
        }),
      ],
      commentCount: 3,
    },
    expect.objectContaining({
      id: "person",
      root: expect.objectContaining({ authorType: "User", self: false }),
    }),
    // A thread without a readable root keeps only its identity.
    { id: "no-root", isResolved: false, isOutdated: false },
  ]);
  expect(JSON.stringify(payload)).not.toMatch(/"body"/);
  const query = JSON.parse(
    String(fetch.mock.calls.find(([url]) => String(url).endsWith("/graphql"))?.[1]?.body),
  ).query as string;
  expect(query).toContain("root: comments(first:1)");
  expect(query).toContain("recent: comments(last:5)");
  // The 32-bit `databaseId` is deprecated on review comments; only the
  // repository still reads it.
  expect(query.match(/\bdatabaseId\b/g)).toHaveLength(1);
  expect(query.match(/\bfullDatabaseId\b/g)).toHaveLength(2);
  expect(query).not.toContain("body");
});

it("describes at most fifty unresolved threads in detail", async () => {
  const { collect, graphs } = setup();
  (graphs[0].data.repository.pullRequest.reviewThreads.nodes as unknown[]) = Array.from(
    { length: 60 },
    (_, index) => ({
      id: `t${index}`,
      isResolved: false,
      isOutdated: false,
      path: "a.ts",
      line: 1,
      root: {
        nodes: [
          {
            fullDatabaseId: String(index + 1),
            createdAt: "2026-12-08T00:00:00Z",
            author: { __typename: "Bot", login: "bot" },
          },
        ],
      },
      recent: { totalCount: 1, nodes: [] },
    }),
  );
  const threads = (
    (await collect()).payload as { reviewEvidence: { unresolvedThreads: { root?: unknown }[] } }
  ).reviewEvidence.unresolvedThreads;
  expect(threads).toHaveLength(60);
  expect(threads.filter((thread) => thread.root)).toHaveLength(50);
});

it("paginates reviews and threads independently and preserves later unresolved threads", async () => {
  const { collect, graphs, fetch } = setup();
  graphs[0].data.repository.pullRequest.reviewThreads.pageInfo = {
    hasNextPage: true,
    endCursor: "next-thread",
  };
  const second = graph();
  second.data.repository.pullRequest.reviewThreads.nodes = [
    { id: "later", isResolved: false, isOutdated: false },
  ];
  graphs.push(second);
  expect((await collect()).payload.threads).toBe("blocked");
  const requests = fetch.mock.calls.filter(([url]) => String(url).endsWith("/graphql"));
  expect(JSON.parse(String(requests[1][1]?.body)).variables).toMatchObject({
    readReviews: false,
    readThreads: true,
    threads: "next-thread",
  });
});

it("rejects mixed GraphQL identities and incomplete/error-bearing GraphQL data", async () => {
  const { collect, graphs } = setup();
  graphs[0].data.repository.databaseId = 888;
  await expect(collect()).rejects.toMatchObject({ code: "github_changed_during_refresh" });
});

it("test-merge check failures supersede successful current-head checks", async () => {
  const { collect, graphs, routes } = setup();
  graphs[0].data.repository.pullRequest.potentialMergeCommit = {
    oid: mergeSha,
    parents: { nodes: [{ oid: base }, { oid: head }], pageInfo: done },
  };
  routes.set(`/commits/${mergeSha}/check-runs`, {
    check_runs: [check({ head_sha: mergeSha, conclusion: "failure" })],
  });
  routes.set(`/commits/${mergeSha}/statuses`, []);
  expect((await collect()).payload).toMatchObject({
    checks: "blocked",
    checkEvidence: { selectedSha: mergeSha },
  });
});

it("rejects a test-merge receipt generated from a different base", async () => {
  const { collect, graphs } = setup();
  graphs[0].data.repository.pullRequest.potentialMergeCommit = {
    oid: mergeSha,
    parents: { nodes: [{ oid: mergeSha }, { oid: head }], pageInfo: done },
  };
  await expect(collect()).rejects.toMatchObject({ code: "github_changed_during_refresh" });
});

it.each(["pull_request", "workflow_dispatch"])(
  "verifies Actions %s event provenance",
  async (event) => {
    const { collect, routes } = setup();
    routes.set(`/commits/${head}/check-runs`, {
      check_runs: [check({ app: { id: 15368, slug: "github-actions" } })],
    });
    routes.set("/actions/runs", {
      workflow_runs: [{ id: 100, check_suite_id: 1, head_sha: head, event }],
    });
    expect((await collect()).payload.checks).toBe(event === "pull_request" ? "passed" : "blocked");
  },
);

it("Actions checks remain unknown when run-event permissions are missing", async () => {
  const { collect, input, routes } = setup();
  delete input.installationPermissions.actions;
  routes.set(`/commits/${head}/check-runs`, {
    check_runs: [check({ app: { id: 15368, slug: "github-actions" } })],
  });
  expect((await collect()).payload).toMatchObject({
    checks: "unknown",
    blockers: [{ code: "github_actions_provenance_unknown", requirement: "ci" }],
  });
});

it.each(["UNKNOWN", "CONFLICTING"])("does not pass %s mergeability", async (mergeable) => {
  const { collect, graphs, pulls } = setup();
  graphs[0].data.repository.pullRequest.mergeable = mergeable;
  pulls[0].mergeable = pulls[1].mergeable = mergeable === "UNKNOWN" ? null : false;
  expect((await collect()).payload.mergeability).toBe(
    mergeable === "UNKNOWN" ? "unknown" : "blocked",
  );
});

it.each([
  { status: 401, code: "github_access_denied" },
  { status: 403, code: "github_access_denied" },
  { status: 404, code: "github_not_found" },
  { status: 429, code: "github_rate_limited" },
  { status: 500, code: "github_unavailable" },
])("sanitizes HTTP $status errors", async ({ status, code }) => {
  const { collect, routes } = setup();
  routes.set(
    "/rules/branches/main",
    Response.json({ private: "private-app-token provider details" }, { status }),
  );
  await expect(collect()).rejects.toMatchObject({ code, status });
});

it("recognizes a rate-limited 403 from headers", async () => {
  const { collect, routes } = setup();
  routes.set(
    "/rules/branches/main",
    new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
  );
  await expect(collect()).rejects.toMatchObject({ code: "github_rate_limited", status: 403 });
});

it("fails before requests when required App permission is missing", async () => {
  const { collect, input, fetch } = setup();
  delete input.installationPermissions.checks;
  await expect(collect()).rejects.toMatchObject({ code: "github_permission_missing" });
  expect(fetch).not.toHaveBeenCalled();
});

it("never follows provider redirect URLs with the installation token", async () => {
  const { collect, routes } = setup();
  routes.set(
    "/rules/branches/main",
    new Response(null, { status: 302, headers: { location: "https://evil.example/token" } }),
  );
  await expect(collect()).rejects.toMatchObject({ code: "github_unavailable", status: 302 });
});

it("bounds REST pagination and constructs all page URLs itself", async () => {
  const { collect, routes, fetch } = setup();
  routes.set("/rules/branches/main", () =>
    Response.json([], { headers: { link: '<https://evil.example/token>; rel="next"' } }),
  );
  await expect(collect()).rejects.toMatchObject({ code: "github_pagination_limit" });
  expect(fetch.mock.calls.filter(([url]) => String(url).includes("/rules/branches/"))).toHaveLength(
    5,
  );
  expect(
    fetch.mock.calls.every(([url]) => new URL(String(url)).hostname === "api.github.com"),
  ).toBe(true);
});

it("rejects a truncated check envelope even when the partial visible list is successful", async () => {
  const { collect, routes } = setup();
  routes.set(`/commits/${head}/check-runs`, { total_count: 2, check_runs: [check()] });
  await expect(collect()).rejects.toMatchObject({ code: "github_invalid_response" });
});

it("rejects oversized response bodies before decoding", async () => {
  const { collect, routes } = setup();
  routes.set(
    "/rules/branches/main",
    new Response("[]", { headers: { "content-length": "99999999" } }),
  );
  await expect(collect()).rejects.toMatchObject({ code: "github_invalid_response" });
});

it("bounds a provider that never settles fetch", async () => {
  const { collect } = setup();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => undefined)),
  );
  const work = collect();
  const rejected = expect(work).rejects.toMatchObject({ code: "github_request_aborted" });
  await vi.advanceTimersByTimeAsync(12_001);
  await rejected;
});

it("does not start a request for an already aborted collection", async () => {
  const { collect, controller, fetch } = setup();
  controller.abort();
  await expect(collect()).rejects.toMatchObject({ code: "github_request_aborted" });
  expect(fetch).not.toHaveBeenCalled();
});
