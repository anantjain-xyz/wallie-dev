import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

const { mintToken } = vi.hoisted(() => ({ mintToken: vi.fn() }));
vi.mock("@octokit/app", () => ({
  App: class {
    octokit = { request: async () => ({ data: { id: 7 } }) };
  },
}));
vi.mock("@/features/github/config", () => ({ resolveGitHubAppConfig: () => ({}) }));
vi.mock("@/features/github/pr-verification-auth", () => ({ mintDeploymentReadToken: mintToken }));

const now = Date.parse("2026-12-20T12:00:00Z");
const day = 24 * 60 * 60_000;
const minute = 60_000;

type History = {
  /** How long before now each deployment was created, newest first. */
  ages: number[];
  days: number;
  maxDeployments: number;
  requestMs: number;
};

let runs = 0;

/** Runs the script as a dry run against a GitHub that holds the given deployments. */
async function backfill({ ages, days, maxDeployments, requestMs }: History) {
  let clock = now;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const deployments = ages.map((age, index) => ({
    created_at: new Date(now - age).toISOString(),
    environment: "Production",
    id: ages.length - index,
    sha: "a".repeat(40),
  }));

  const minted = new Map<string, number>();
  mintToken.mockImplementation(async () => {
    const token = `token-${minted.size}`;
    minted.set(token, clock);
    return { token };
  });
  vi.stubGlobal("fetch", async (input: string, options: { headers: { authorization: string } }) => {
    const mintedAt = minted.get(options.headers.authorization.replace("Bearer ", ""));
    if (mintedAt === undefined || clock - mintedAt >= 60 * minute) {
      return new Response("Bad credentials", { status: 401 });
    }
    clock += requestMs;
    const url = new URL(input);
    const statuses = /\/deployments\/(\d+)\/statuses$/.exec(url.pathname);
    if (statuses) {
      return Response.json([
        { created_at: new Date(now).toISOString(), id: Number(statuses[1]), state: "success" },
      ]);
    }
    // GitHub serves at most 100 per page, 30 by default.
    const perPage = Math.min(Number(url.searchParams.get("per_page") ?? 30), 100);
    const page = Number(url.searchParams.get("page") ?? 1);
    return Response.json(deployments.slice((page - 1) * perPage, page * perPage));
  });

  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;
  const visited: number[] = [];
  try {
    process.argv = [
      ...["node", "backfill", "--repository", "acme/app", "--repository-id", "1"],
      ...["--days", String(days), "--max-deployments", String(maxDeployments)],
    ];
    const summary = await new Promise<string>((resolve) => {
      vi.spyOn(console, "log").mockImplementation((line: string) => {
        const deployment = /^would record deployment (\d+)/.exec(line);
        if (deployment) visited.push(Number(deployment[1]));
        if (line.startsWith("{")) resolve(line);
      });
      vi.spyOn(console, "error").mockImplementation(resolve);
      runs += 1;
      void import(/* @vite-ignore */ `../../../scripts/backfill-github-deployments.ts?run=${runs}`);
    });
    return { summary, visited };
  } finally {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
  }
}

const history: fc.Arbitrary<History> = fc
  .record({
    days: fc.integer({ min: 1, max: 60 }),
    maxDeployments: fc.oneof(fc.integer({ min: 1, max: 400 }), fc.constant(3000)),
    older: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 150 })),
    recent: fc.oneof(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 100, max: 350 })),
    requestMs: fc.constantFrom(0, 200, 20_000),
  })
  .map(({ recent, older, days, ...rest }) => ({
    ...rest,
    ages: [
      ...Array.from({ length: recent }, (_, index) => ((index + 0.5) / recent) * days * day),
      ...Array.from({ length: older }, (_, index) => (days + index + 0.5) * day),
    ],
    days,
  }));

describe("GitHub deployment backfill script", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function expectWholeWindow(input: History) {
    const { summary, visited } = await backfill(input);
    const recent = input.ages.filter((age) => age <= input.days * day).length;
    const kept = Math.min(recent, input.maxDeployments);
    const newest = input.ages.length;
    expect(summary).toMatch(/^\{/);
    // Oldest first, ending with the newest deployment.
    expect(visited).toEqual(Array.from({ length: kept }, (_, index) => newest - kept + 1 + index));
    const report = JSON.parse(summary) as { deployments: number; truncated: boolean };
    expect(report.deployments).toBe(kept);
    expect(report.truncated).toBe(recent > input.maxDeployments);
  }

  // Fix: 651fc967 (#1199)
  it("visits every deployment inside the --days window up to the cap, oldest first, and says when the cap cut it short", async () => {
    // Exactly the cap: within a page, and at the end of a full page with nothing or more after it.
    const atCap = (ages: number[], maxDeployments: number): [History] => [
      { ages, days: 30, maxDeployments, requestMs: 0 },
    ];
    const recent = (length: number) => Array.from({ length }, (_, index) => (index + 0.5) * minute);
    await fc.assert(fc.asyncProperty(history, expectWholeWindow), {
      examples: [
        atCap(recent(3), 3),
        atCap(recent(100), 100),
        atCap([...recent(100), 31 * day], 100),
        atCap(recent(101), 100),
      ],
      numRuns: 40,
    });
  }, 60_000);

  // Fix: 651fc967 (#1199)
  it("keeps a valid token for a backfill of any length", async () => {
    const long = fc.record({
      ages: fc
        .integer({ min: 190, max: 300 })
        .map((length) => Array.from({ length }, (_, index) => (index + 0.5) * minute)),
      days: fc.constant(30),
      maxDeployments: fc.constant(3000),
      requestMs: fc.integer({ min: 19_500, max: 20_000 }), // a request times out at 20 s
    });
    await fc.assert(fc.asyncProperty(long, expectWholeWindow), { numRuns: 10 });
  }, 60_000);
});
