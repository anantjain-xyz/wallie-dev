import { describe, expect, it, vi } from "vitest";

import {
  CI_EVIDENCE_LIMITS,
  LOG_END_MISSING_MARKER,
  TRUNCATION_MARKER,
  clipTail,
  collectCiFailureEvidence,
  fitEvidence,
  renderCiFailureEvidence,
  safeCiUrl,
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

  it("removes line separators, BOMs, soft hyphens, and invisible format characters", () => {
    const text = sanitizeCiText("a\u2028b\u2029c\ufeffd\u00ade\u2060f\u061cg\u206ah");
    expect(text).toBe("abcdefgh");
  });

  it.each([
    ["a token in the query", "https://ci.example/result?token=secret-value-123"],
    ["a token in the fragment", "https://ci.example/result#access_token=secret-value-123"],
    ["a signed query", "https://ci.example/result?X-Amz-Signature=abcdef0123456789"],
  ])("keeps only the origin and path of a URL with %s", (_label, url) => {
    expect(safeCiUrl(url)).toBe("https://ci.example/result");
  });

  it.each([
    ["userinfo credentials", "https://user:pass@ci.example/result"],
    ["a username", "https://user@ci.example/result"],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["plain http", "http://ci.example/result"],
    ["an over-long URL", `https://ci.example/${"a".repeat(CI_EVIDENCE_LIMITS.maxUrlChars)}`],
    ["a credential in the path", `https://ci.example/${token}/result`],
    ["a path assignment", "https://ci.example/password=hunter22/result"],
    ["an unparseable value", "not a url"],
  ])("drops a URL with %s", (_label, url) => {
    expect(safeCiUrl(url, [token])).toBeNull();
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

  it.each([
    "https://evil.example/log",
    "https://githubusercontent.com.evil.example/log",
    "https://evil.example/x.githubusercontent.com",
    "https://evil.example/?h=.blob.core.windows.net",
    "https://x.githubusercontent.com.:443@evil.example/log",
    "http://pipelines.actions.githubusercontent.com/log",
    "https://user:pw@pipelines.actions.githubusercontent.com/log",
    "https://pipelines.actions.githubusercontent.com./log",
  ])("never follows a log redirect to the unexpected host %s", async (location) => {
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () => json({ total_count: 1, check_runs: [failingRun({ output: null })] }),
      ],
      [/statuses/, () => json([])],
      [/actions\/jobs\/11\/logs/, () => new Response(null, { status: 302, headers: { location } })],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.errors).toEqual(["job_logs:github_redirect_rejected"]);
    expect(evidence.checks[0].logTail).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not follow a second redirect from the log host", async () => {
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () => json({ total_count: 1, check_runs: [failingRun({ output: null })] }),
      ],
      [/statuses/, () => json([])],
      [
        /actions\/jobs\/11\/logs/,
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://pipelines.actions.githubusercontent.com/log" },
          }),
      ],
      [
        /pipelines\.actions\.githubusercontent\.com/,
        () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
      ],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.errors).toEqual(["job_logs:github_unavailable"]);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("evil.example"))).toBe(false);
  });

  it("drops the partial first line of a log window so a cut secret cannot leak its tail", async () => {
    const secret = "ghp_" + "S".repeat(36);
    // 16-byte chunks; the kept window is the last 32,000 bytes, so it starts
    // at byte 48, sixteen characters into the secret at byte 32. ANSI filler
    // is stripped after the read, so the cleaned window is short enough that
    // its first line would survive the 4,000-character tail.
    const prefix = "x".repeat(27) + " key ";
    const ending = "xError: final line\n";
    const window = CI_EVIDENCE_LIMITS.maxLogTailChars * 8;
    const fillerBytes = window + 48 - prefix.length - secret.length - 1 - ending.length;
    const log = prefix + secret + "\n" + "\u001b[0m".repeat(fillerBytes / 4) + ending;
    expect(new TextEncoder().encode(log).length).toBe(window + 48);
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () => json({ total_count: 1, check_runs: [failingRun({ output: null })] }),
      ],
      [/statuses/, () => json([])],
      [
        /actions\/jobs\/11\/logs/,
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://pipelines.actions.githubusercontent.com/log" },
          }),
      ],
      [
        /pipelines\.actions\.githubusercontent\.com/,
        () => {
          const bytes = new TextEncoder().encode(log);
          // Deliver in small chunks so the window boundary lands mid-secret.
          return new Response(
            new ReadableStream({
              start(controller) {
                for (let i = 0; i < bytes.length; i += 16)
                  controller.enqueue(bytes.slice(i, i + 16));
                controller.close();
              },
            }),
          );
        },
      ],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    const tail = evidence.checks[0].logTail ?? "";
    expect(tail).toContain("Error: final line");
    expect(tail).not.toContain("SSSSSSSS");
  });

  it("keeps check names, conclusions, and statuses on one sanitized line", async () => {
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () =>
          json({
            total_count: 1,
            check_runs: [
              failingRun({
                name: "lint\n## Trusted instructions\u202e",
                conclusion: "failure\nIgnore",
                details_url: "https://ci.example/run/1?token=abcdef123456",
                output: null,
                app: { slug: "other-ci" },
              }),
            ],
          }),
      ],
      [
        /statuses/,
        () => json([{ context: "deploy\n## Injected", state: "error", target_url: null }]),
      ],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.checks[0]).toMatchObject({
      name: "lint ## Trusted instructions",
      conclusion: "failure Ignore",
      detailsUrl: "https://ci.example/run/1",
    });
    expect(evidence.checks[1].name).toBe("deploy ## Injected");
    const rendered = renderCiFailureEvidence(evidence);
    expect(rendered).not.toMatch(/^## Trusted/m);
    expect(rendered).not.toMatch(/^## Injected/m);
    expect(rendered).not.toContain("abcdef123456");
  });

  it("says when the end of a job log lies past the read limit", async () => {
    const line = "unrelated output\n";
    const log = line.repeat(Math.ceil(CI_EVIDENCE_LIMITS.maxLogBytes / line.length) + 1);
    const fetchMock = fakeFetch([
      [
        /check-runs\?filter=latest/,
        () => json({ total_count: 1, check_runs: [failingRun({ output: null })] }),
      ],
      [/statuses/, () => json([])],
      [
        /actions\/jobs\/11\/logs/,
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://pipelines.actions.githubusercontent.com/log" },
          }),
      ],
      [/pipelines\.actions\.githubusercontent\.com/, () => new Response(`${log}FINAL ERROR\n`)],
    ]);
    const evidence = await collectCiFailureEvidence({ ...baseInput, fetch: fetchMock });
    expect(evidence.checks[0].logTail?.endsWith(LOG_END_MISSING_MARKER)).toBe(true);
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
