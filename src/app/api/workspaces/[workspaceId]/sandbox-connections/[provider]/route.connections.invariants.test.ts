import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const mocked = vi.hoisted(() => ({ saveVercelSandboxConnection: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async () => ({
    context: { currentMember: { id: "member", role: "owner" }, workspace: { id: workspaceId } },
    ok: true,
  }),
}));
vi.mock("@/lib/sandbox-connections/server", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sandbox-connections/server")>()),
  acquireSandboxConnectionMutationLock: async () => async () => {},
  adoptSandboxProviderIfNoDefault: async () => null,
  loadWorkspaceSandboxConnection: async () => null,
}));
vi.mock("@/lib/vercel-sandbox/server", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/vercel-sandbox/server")>()),
  saveVercelSandboxConnection: mocked.saveVercelSandboxConnection,
}));

import { PUT } from "./route";

const realImmediate = globalThis.setImmediate;

type Answer = { body: "valid" | "html" | "empty"; status: number } | "network-error" | "never";

const answer = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      body: fc.constantFrom<"valid" | "html" | "empty">("valid", "html", "empty"),
      status: fc.oneof(
        { weight: 3, arbitrary: fc.constantFrom(401, 403, 404) },
        { weight: 2, arbitrary: fc.constantFrom(400, 402, 409, 429, 500, 502, 503) },
        { weight: 1, arbitrary: fc.integer({ min: 400, max: 599 }) },
      ),
    }),
  },
  { weight: 1, arbitrary: fc.constantFrom<Answer>("network-error", "never") },
);
const success = fc.constant<Answer>({ body: "valid", status: 200 });
const brokenSuccess = fc.constant<Answer>({ body: "html", status: 200 });

async function respond(given: Answer, valid: unknown): Promise<Response> {
  if (given === "never") return new Promise(() => {});
  if (given === "network-error") throw new TypeError("fetch failed");
  const body = { empty: "", html: "<html>Bad gateway</html>", valid: JSON.stringify(valid) };
  return new Response(body[given.body], { status: given.status });
}
/** Moves the clock only while the request waits for a timer, never past work still under way. */
async function settle(pending: Promise<Response>): Promise<Response> {
  let settled = false;
  const mark = () => {
    settled = true;
  };
  pending.then(mark, mark);
  for (let timers = 0; !settled && timers < 50; timers += 1) {
    for (let turn = 0; !settled && turn < 20; turn += 1) {
      await new Promise<void>((resolve) => realImmediate(resolve));
    }
    if (!settled) await vi.advanceTimersToNextTimerAsync();
  }
  return pending;
}
const statusOf = (given: Answer) => (typeof given === "string" ? null : given.status);

describe("saving a Vercel sandbox connection", () => {
  beforeEach(() => {
    // The Vercel SDK looks for an agent's file on disk once per process to label its requests.
    // settle() cannot see that wait, so on a slow disk it ran the clock past the deadline.
    vi.stubEnv("VERCEL_SANDBOX_TELEMETRY_DISABLED", "1");
    vi.useFakeTimers();
    // Otherwise the SDK's first listing looks for a coding agent on disk, which
    // `settle` cannot see, and a slow disk reads as an expired deadline.
    vi.stubEnv("VERCEL_TELEMETRY_DISABLED", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocked.saveVercelSandboxConnection.mockResolvedValue({ status: "connected" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Fix: 0566fa3e (#1268)
  it("answers 422 exactly when Vercel refused the credentials: 401 or 403 from either check, or 404 for the project", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          answer.map((project) => ({ project, sandboxes: null })),
          // The project check passes on its status; its body only supplies the name.
          fc
            .tuple(
              fc.oneof(success, brokenSuccess),
              fc.oneof({ weight: 4, arbitrary: answer }, success, brokenSuccess),
            )
            .map(([project, sandboxes]) => ({ project, sandboxes: sandboxes as Answer | null })),
        ),
        async ({ project, sandboxes }) => {
          vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            return url.hostname === "api.vercel.com" && url.pathname.startsWith("/v9/projects/")
              ? respond(project, { name: "Project" })
              : respond(sandboxes!, { pagination: { count: 0, next: null }, sandboxes: [] });
          });

          const pending = PUT(
            new Request("http://localhost/", {
              body: JSON.stringify({ projectId: "prj_1", teamId: "team_1", token: "vercel-token" }),
              method: "PUT",
            }),
            { params: Promise.resolve({ provider: "vercel", workspaceId }) },
          );
          vi.mocked(console.warn).mockClear();
          const response = await settle(pending);

          const refused =
            sandboxes === null
              ? [401, 403, 404].includes(statusOf(project) ?? 0)
              : [401, 403].includes(statusOf(sandboxes) ?? 0);
          const accepted =
            sandboxes !== null &&
            typeof sandboxes !== "string" &&
            sandboxes.status === 200 &&
            sandboxes.body === "valid";
          const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
          expect(response.status, logged).toBe(accepted ? 200 : refused ? 422 : 400);
        },
      ),
      { numRuns: 200 },
    );
  });
});
