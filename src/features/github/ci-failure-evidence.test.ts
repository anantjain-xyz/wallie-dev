import { describe, expect, it, vi } from "vitest";

import {
  CI_EVIDENCE_LIMITS,
  TRUNCATION_MARKER,
  clipTail,
  collectCiFailureEvidence,
  fitEvidence,
  renderCiFailureEvidence,
  sanitizeCiText,
  type CiFailureEvidence,
} from "./ci-failure-evidence";

const head = "a".repeat(40);
const token = "ghs_installationtoken1234567890";

type Route = (url: string, init: RequestInit) => Response | Promise<Response>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function fakeFetch(routes: Array<[RegExp, Route]>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    for (const [pattern, route] of routes) if (pattern.test(url)) return route(url, init ?? {});
    return json({ message: "not found" }, 404);
  });
}

const failingRun = (overrides: Record<string, unknown> = {}) => ({
  id: 11,
  name: "lint",
  head_sha: head,
  status: "completed",
  conclusion: "failure",
  details_url: "https://github.com/acme/app/actions/runs/1/job/11",
  app: { slug: "github-actions" },
  output: { title: "Lint failed", summary: "2 errors", annotations_count: 1 },
  ...overrides,
});

const baseInput = {
  token,
  repositoryFullName: "acme/app",
  headSha: head,
  failedChecks: [{ kind: "check_run" as const, name: "lint", conclusion: "failure" }],
  installationPermissions: { actions: "read" },
  signal: new AbortController().signal,
  now: () => new Date("2026-12-08T00:00:00Z"),
};

describe("CI failure evidence sanitizing", () => {
  it("strips ANSI escapes and control characters and redacts secrets", () => {
    const text = sanitizeCiText(
      `\u001b[31merror\u001b[0m\r\nTOKEN=${token}\u0007\u202e ok \u001b]8;;https://x\u0007link`,
      [token],
    );
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u0007");
    expect(text).not.toContain("\u202e");
    expect(text).not.toContain(token);
    expect(text).toContain("error\n");
  });

  it("marks a clipped tail", () => {
    const clipped = clipTail("x".repeat(100), 40);
    expect(clipped.truncated).toBe(true);
    expect(clipped.text.startsWith(TRUNCATION_MARKER)).toBe(true);
    expect(clipped.text.length).toBeLessThanOrEqual(40);
  });
});

describe("CI failure evidence collection", () => {
  it("collects check output, annotations, and the Actions log tail without leaking the token", async () => {
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () =>
          json({
            total_count: 2,
            check_runs: [failingRun(), failingRun({ id: 12, name: "unit", conclusion: "success" })],
          }),
      ],
      [
        /statuses/,
        () =>
          json([
            {
              context: "deploy",
              state: "error",
              description: "preview failed",
              target_url: "javascript:alert(1)",
            },
          ]),
      ],
      [
        /check-runs\/11\/annotations/,
        () =>
          json([
            {
              path: "src/a.ts",
              start_line: 3,
              annotation_level: "failure",
              message: `bad ${token}`,
            },
          ]),
      ],
      [
        /actions\/jobs\/11\/logs/,
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://pipelines.actions.githubusercontent.com/log?sig=1" },
          }),
      ],
      [
        /pipelines\.actions\.githubusercontent\.com/,
        (_url, init) => {
          expect(JSON.stringify(init.headers)).not.toContain(token);
          return new Response("2026-12-08T00:00:00.0000000Z \u001b[31mError: boom\u001b[0m\n");
        },
      ],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence).toMatchObject({ version: 1, reason: "ci_failure", headSha: head, errors: [] });
    expect(evidence.checks).toHaveLength(2);
    expect(evidence.checks[0]).toMatchObject({
      kind: "check_run",
      name: "lint",
      app: "github-actions",
      title: "Lint failed",
      summary: "2 errors",
      logTail: "Error: boom",
    });
    expect(evidence.checks[0].annotations[0]).toMatchObject({ path: "src/a.ts", startLine: 3 });
    expect(JSON.stringify(evidence)).not.toContain(token);
    expect(evidence.checks[1]).toMatchObject({ kind: "status", name: "deploy", detailsUrl: null });
    const rendered = renderCiFailureEvidence(evidence);
    expect(rendered).toContain(`Failing CI on commit ${head}`);
    expect(rendered).toContain("Error: boom");
    // GitHub API requests use the token; nothing else does.
    for (const [url, init] of fetchMock.mock.calls) {
      const auth = JSON.stringify((init as RequestInit).headers);
      expect(auth.includes(token)).toBe(String(url).startsWith("https://api.github.com/"));
      expect((init as RequestInit).redirect).toBe("manual");
    }
  });

  it("rejects a log redirect to an unexpected host", async () => {
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () => json({ total_count: 1, check_runs: [failingRun({ output: null })] }),
      ],
      [/statuses/, () => json([])],
      [
        /actions\/jobs\/11\/logs/,
        () =>
          new Response(null, { status: 302, headers: { location: "https://evil.example/log" } }),
      ],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.errors).toEqual(["job_logs:github_redirect_rejected"]);
    expect(evidence.checks[0].logTail).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("evil.example"))).toBe(false);
  });

  it("skips job logs without the Actions permission", async () => {
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () => json({ total_count: 1, check_runs: [failingRun({ output: null })] }),
      ],
      [/statuses/, () => json([])],
    ]);
    const evidence = await collectCiFailureEvidence({
      ...baseInput,
      installationPermissions: {},
      fetch: fetchMock,
    });
    expect(evidence.errors).toEqual(["job_logs:github_actions_permission_missing"]);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/logs"))).toBe(false);
  });

  it("degrades to the observed check names when GitHub is rate limited", async () => {
    const fetchMock = fakeFetch([
      [/./, () => json({ message: "rate" }, 403, { "x-ratelimit-remaining": "0" })],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.checks).toEqual([]);
    expect(evidence.omittedChecks).toEqual([
      { kind: "check_run", name: "lint", conclusion: "failure" },
    ]);
    expect(evidence.errors).toEqual([
      "check_runs:github_rate_limited",
      "statuses:github_rate_limited",
    ]);
    // Once rate limited, no further request is sent.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("survives network errors and invalid bodies", async () => {
    const fetchMock = fakeFetch([
      [/check-runs\?filter=latest/, () => Promise.reject(new TypeError("network"))],
      [/statuses/, () => new Response("not json")],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.errors).toEqual([
      "check_runs:github_unavailable",
      "statuses:github_invalid_response",
    ]);
    expect(evidence.omittedChecks).toHaveLength(1);
  });

  it("follows pagination up to the page cap", async () => {
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        (url) => {
          const page = Number(new URL(url).searchParams.get("page"));
          return json({
            total_count: 1000,
            check_runs: [
              failingRun({ id: page, name: `job ${page}`, output: null, app: { slug: "ci" } }),
            ],
          });
        },
      ],
      [/statuses/, () => json([])],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.checks.map((check) => check.name)).toEqual(["job 1", "job 2", "job 3"]);
    expect(evidence.errors).toEqual(["check_runs:github_pagination_limit"]);
  });

  it("caps detailed checks and total text, listing the rest by name", async () => {
    const runs = Array.from({ length: 20 }, (_, index) =>
      failingRun({
        id: index + 1,
        name: `job ${index + 1}`,
        app: { slug: "ci" },
        output: { title: "t", summary: "s".repeat(10_000), annotations_count: 0 },
      }),
    );
    const fetchMock = fakeFetch([
      [/check-runs\?filter=latest/, () => json({ total_count: 20, check_runs: runs })],
      [/statuses/, () => json([])],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.checks.length).toBeLessThanOrEqual(CI_EVIDENCE_LIMITS.maxDetailedChecks);
    const text = evidence.checks.reduce((sum, check) => sum + (check.summary?.length ?? 0), 0);
    expect(text).toBeLessThanOrEqual(CI_EVIDENCE_LIMITS.maxTotalChars);
    expect(evidence.truncated).toBe(true);
    // The observed "lint" failure is listed too.
    expect(evidence.omittedChecks.length).toBe(20 - evidence.checks.length + 1);
    expect(evidence.checks[0].summary).toContain(TRUNCATION_MARKER);
    expect(renderCiFailureEvidence(evidence).length).toBeLessThanOrEqual(40_000);
  });

  it("refuses an invalid repository name without any request", async () => {
    const fetchMock = fakeFetch([]);
    const evidence = await collectCiFailureEvidence({
      ...baseInput,
      repositoryFullName: "../x",
      fetch: fetchMock,
    });
    expect(evidence.errors).toEqual(["github_invalid_input"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("CI failure evidence fitting", () => {
  it("drops log tails first to stay under the byte cap", () => {
    const evidence: CiFailureEvidence = {
      version: 1,
      reason: "ci_failure",
      headSha: head,
      collectedAt: "2026-12-08T00:00:00.000Z",
      checks: Array.from({ length: 8 }, (_, index) => ({
        kind: "check_run" as const,
        name: `job ${index}`,
        app: null,
        conclusion: "failure",
        detailsUrl: null,
        title: null,
        summary: "short",
        annotations: [],
        logTail: "é".repeat(8_000),
        truncated: false,
      })),
      omittedChecks: [],
      truncated: false,
      errors: [],
    };
    const fitted = fitEvidence(evidence);
    expect(new TextEncoder().encode(JSON.stringify(fitted)).length).toBeLessThanOrEqual(
      CI_EVIDENCE_LIMITS.maxEvidenceBytes,
    );
    expect(
      fitted.checks.every((check) => check.logTail === null && check.summary === "short"),
    ).toBe(true);
    expect(fitted.truncated).toBe(true);
  });
});
