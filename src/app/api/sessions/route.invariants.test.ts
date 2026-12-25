import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

const mocked = vi.hoisted(() => ({
  createSessionWithFirstJob: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  loadSessionFirstRunPrerequisites: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));
vi.mock("@/lib/sessions/generate-title", () => ({ generateSessionTitle: async () => null }));
vi.mock("@/lib/factory-definitions/runtime-definition", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/factory-definitions/runtime-definition")>()),
  loadActiveFactoryExecution: async () => null,
}));
vi.mock("@/lib/wallie/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wallie/service")>()),
  assertSessionSandboxCapabilityReady: async () => undefined,
  createSessionWithFirstJob: mocked.createSessionWithFirstJob,
  loadSessionFirstRunPrerequisites: mocked.loadSessionFirstRunPrerequisites,
}));

import { POST } from "./route";

const WORKSPACES = [
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
] as const;
const FACTORY_ID = "77777777-7777-4777-8777-777777777777";
const REPOSITORY_IDS = {
  onboarding: "55555555-5555-4555-8555-555555555555",
  other: "66666666-6666-4666-8666-666666666666",
  primary: "44444444-4444-4444-8444-444444444444",
} as const;

type RepositoryState = "absent" | "active" | "archived";
type Repositories = Record<keyof typeof REPOSITORY_IDS, RepositoryState>;
type Row = Record<string, unknown>;

/** Rows behind the reads the route makes, filtered by the columns a row has. */
function database(repositories: Repositories) {
  const rows: Record<string, Row[]> = {
    factories: [
      { factory_members: [], id: FACTORY_ID, is_default: true, name: "Default", status: "active" },
    ],
    github_repositories: Object.entries(repositories)
      .filter(([, state]) => state !== "absent")
      .map(([name, state]) => ({
        default_branch: "main",
        default_programming_language: null,
        full_name: `acme/${name}`,
        html_url: `https://github.com/acme/${name}`,
        id: REPOSITORY_IDS[name as keyof Repositories],
        is_archived: state === "archived",
        private: true,
      })),
    workspace_onboarding: [
      { selected_github_repository_id: REPOSITORY_IDS.onboarding, status: "completed" },
    ],
    workspace_repository_profiles: [{ github_repository_id: REPOSITORY_IDS.primary }],
  };
  return {
    from(table: string) {
      if (!rows[table]) throw new Error(`unexpected table ${table}`);
      let matching = rows[table];
      const query = {
        eq(column: string, value: unknown) {
          matching = matching.filter((row) => !(column in row) || row[column] === value);
          return query;
        },
        is: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: matching[0] ?? null, error: null }),
        order: () => query,
        select: () => query,
        then: (resolve: (value: { data: Row[]; error: null }) => void) =>
          resolve({ data: matching, error: null }),
      };
      return query;
    },
  };
}

function signIn(caller: { userId: string; workspaceId: string }, repositories: Repositories) {
  const client = database(repositories);
  mocked.createSupabaseAdminClient.mockReturnValue(client);
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: caller.userId, is_active: true, kind: "human", role: "owner" },
      supabase: client,
      user: { id: caller.userId },
      workspace: { id: caller.workspaceId, name: "Acme", slug: "acme" },
    },
    ok: true,
  });
}

function create(workspaceId: string, githubRepositoryId?: string) {
  return POST(
    new Request("http://localhost/api/sessions", {
      body: JSON.stringify({ githubRepositoryId, promptMd: "Add SSO", workspaceId }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
  );
}

function connection(status: "connected" | "error" | "missing") {
  return {
    agentConfig: { model: "gpt-5.5", provider: "codex" },
    vercelSandboxConnection: {
      connected: status === "connected",
      lastValidationError: null,
      projectId: null,
      projectName: null,
      status,
      teamId: null,
    },
  };
}

beforeEach(() => {
  vi.stubEnv("WALLIE_SANDBOX_IMPL", "vercel");
  vi.useFakeTimers({ toFake: ["Date"] });
  mocked.createSessionWithFirstJob.mockResolvedValue({
    jobId: "job-1",
    number: 7,
    runId: "run-1",
    sessionId: "session-1",
    workspaceSlug: "acme",
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  clearRateLimitsForTesting();
});

describe("POST /api/sessions", () => {
  // Fix: 841acebb (#271)
  it("writes a session only when the sandbox connection and the repository are ready", async () => {
    const states = ["absent", "active", "archived"] as const;
    const connections = ["connected", "error", "missing", "lookup failed"] as const;
    const wrong: string[] = [];
    for (const requested of [undefined, ...Object.values(REPOSITORY_IDS)]) {
      for (const status of connections) {
        for (const primary of states) {
          for (const onboarding of states) {
            for (const other of states) {
              const repositories = { onboarding, other, primary };
              clearRateLimitsForTesting();
              mocked.createSessionWithFirstJob.mockClear();
              signIn({ userId: "user-1", workspaceId: WORKSPACES[0] }, repositories);
              if (status === "lookup failed") {
                mocked.loadSessionFirstRunPrerequisites.mockRejectedValue(new Error("timeout"));
              } else {
                mocked.loadSessionFirstRunPrerequisites.mockResolvedValue(connection(status));
              }

              const response = await create(WORKSPACES[0], requested);

              const all = Object.entries(repositories);
              const repositoryReady = requested
                ? all.some(
                    ([name, state]) =>
                      REPOSITORY_IDS[name as keyof Repositories] === requested &&
                      state === "active",
                  )
                : // Any active one serves. Without one, only an archived configured repository blocks.
                  all.some(([, state]) => state === "active") ||
                  (primary === "absent" && onboarding === "absent");
              const ready = status === "connected" && repositoryReady;
              const writes = mocked.createSessionWithFirstJob.mock.calls.length;
              if (writes !== (ready ? 1 : 0) || response.ok !== ready) {
                wrong.push(
                  `${JSON.stringify({ requested, status, ...repositories })}: ${writes} writes, status ${response.status}`,
                );
              }
            }
          }
        }
      }
    }
    expect(wrong, wrong.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: 7ab0e438 (#1298)
  it("never lets one member of a workspace start more sessions in a minute than the limit, and never slows other members", async () => {
    const { max, windowMs } = RATE_LIMITS.sessionCreate;
    const callers = [
      { userId: "user-1", workspaceId: WORKSPACES[0] },
      { userId: "user-2", workspaceId: WORKSPACES[0] },
      { userId: "user-1", workspaceId: WORKSPACES[1] },
    ];
    const request = (longestPauseMs: number) =>
      fc.record({
        caller: fc.constantFrom(...callers),
        pauseMs: fc.integer({ max: longestPauseMs, min: 0 }),
      });
    await fc.assert(
      fc.asyncProperty(
        // Within one minute, so at least one of the three members exceeds the limit.
        fc.array(request(windowMs / 40), { maxLength: 39, minLength: 3 * max + 1 }),
        fc.array(request(windowMs), { maxLength: 15 }),
        async (burst, later) => {
          clearRateLimitsForTesting();
          mocked.loadSessionFirstRunPrerequisites.mockResolvedValue(connection("connected"));
          let now = Date.parse("2026-12-01T00:00:00.000Z");
          const started = new Map(callers.map((caller) => [caller, [] as number[]]));
          for (const { caller, pauseMs } of [...burst, ...later]) {
            now += pauseMs;
            vi.setSystemTime(now);
            signIn(caller, { onboarding: "absent", other: "absent", primary: "active" });
            mocked.createSessionWithFirstJob.mockClear();

            const response = await create(caller.workspaceId);

            const own = started.get(caller)!;
            const inTheLastMinute = own.filter((at) => at > now - windowMs).length;
            const allowed = inTheLastMinute < max;
            expect(response.status).toBe(allowed ? 201 : 429);
            expect(mocked.createSessionWithFirstJob).toHaveBeenCalledTimes(allowed ? 1 : 0);
            if (allowed) own.push(now);
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
