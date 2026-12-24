// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SandboxProviderSection } from "@/features/settings/sandbox-provider-section";
// The section loads this on demand; importing it here keeps that instant.
import "@/features/settings/vercel-target-picker";
import { SandboxCredentialsRefusedError } from "@/lib/sandbox/credentials-refused";
import type { VercelSandboxCredentials } from "@/lib/vercel-sandbox/contracts";
import type * as VercelSandboxServer from "@/lib/vercel-sandbox/server";

const mocked = vi.hoisted(() => ({
  access: vi.fn(),
  admin: vi.fn(),
  confirmCleanup: vi.fn(),
  listRunning: vi.fn(),
  listVercel: vi.fn(),
  loadConnection: vi.fn(),
  save: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));
vi.mock("@/lib/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandbox")>()),
  listRunningSandboxes: mocked.listRunning,
  stopSandboxById: mocked.stop,
}));
vi.mock("@/lib/sandbox-connections/cleanup-receipts", () => ({
  confirmConnectionSandboxCleanup: mocked.confirmCleanup,
}));
vi.mock("@/lib/sandbox-connections/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandbox-connections/server")>()),
  acquireSandboxConnectionMutationLock: async () => async () => undefined,
  adoptSandboxProviderIfNoDefault: async () => null,
  loadWorkspaceSandboxConnection: mocked.loadConnection,
}));
vi.mock("@/lib/vercel-sandbox/server", async (importOriginal) => ({
  ...(await importOriginal<typeof VercelSandboxServer>()),
  saveVercelSandboxConnection: mocked.save,
}));
vi.mock("@vercel/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/sandbox")>()),
  Sandbox: { list: mocked.listVercel },
}));

import { PUT } from "./route";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const saveUrl = `/api/workspaces/${workspaceId}/sandbox-connections/vercel`;
const PROVIDER_TEXT = "provider-detail";

function put(credentials: VercelSandboxCredentials) {
  return PUT(
    new Request(`http://localhost${saveUrl}`, {
      body: JSON.stringify(credentials),
      headers: { "Content-Type": "application/json" },
      method: "PUT",
    }),
    { params: Promise.resolve({ provider: "vercel", workspaceId }) },
  );
}

beforeEach(() => {
  mocked.access.mockResolvedValue({
    context: { currentMember: { id: "member-1", role: "owner" }, workspace: { id: workspaceId } },
    ok: true,
  });
  mocked.save.mockResolvedValue({ projectName: "Runner", status: "connected" });
  mocked.confirmCleanup.mockResolvedValue(undefined);
  mocked.listVercel.mockResolvedValue({ sandboxes: [] });
  mocked.loadConnection.mockResolvedValue(null);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("replacing a saved Vercel connection", () => {
  // Fix: 713e139a (#564)
  it("succeeds for the same project and team even when the saved token was revoked, after stopping every old sandbox", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ name: "Runner" }));
    const saved = { projectId: "prj_1", teamId: "team_1", token: "saved-token" };
    const targets = [
      { projectId: "prj_1", teamId: "team_1" },
      { projectId: "prj_2", teamId: "team_1" },
      { projectId: "prj_1", teamId: "team_2" },
      { projectId: "prj_2", teamId: "team_2" },
    ];
    const wrong: unknown[] = [];
    for (const target of targets) {
      for (const revoked of [false, true]) {
        for (const sandboxCount of [0, 1, 3]) {
          const sameTarget = target.projectId === saved.projectId && target.teamId === saved.teamId;
          const running = new Set(
            Array.from({ length: sandboxCount }, (_, index) => `sbx_${index}`),
          );
          // Vercel: a token reaches only its own project, and nothing once revoked.
          const authorize = ({ credentials }: { credentials: VercelSandboxCredentials }) => {
            const { projectId, teamId, token } = credentials;
            const valid =
              token === saved.token
                ? !revoked && projectId === saved.projectId && teamId === saved.teamId
                : projectId === target.projectId && teamId === target.teamId;
            if (!valid) {
              throw new SandboxCredentialsRefusedError("vercel", "Vercel refused the token.");
            }
            return projectId === saved.projectId && teamId === saved.teamId;
          };
          mocked.listRunning.mockImplementation(async ({ connection }) =>
            authorize(connection) ? [...running].map((id) => ({ id })) : [],
          );
          mocked.stop.mockImplementation(async (id, { connection }) => {
            if (authorize(connection)) running.delete(id);
          });
          const ownRuns = [...running].map((sandbox_id) => ({
            agent_job_id: null,
            attempt_count: 1,
            sandbox_id,
            source_recovery_required: false,
            status: "success",
            workspace_id: workspaceId,
          }));
          mocked.admin.mockReturnValue({
            from(table: string) {
              let rows: object[] = table === "agent_runs" ? ownRuns : [];
              const query = {
                eq: (column: string) => {
                  if (column === "source_recovery_required") rows = [];
                  return query;
                },
                in: () => query,
                limit: () => query,
                order: () => query,
                select: () => query,
                then: (resolve: (value: { data: object[]; error: null }) => void) =>
                  resolve({ data: rows, error: null }),
              };
              return query;
            },
          });
          mocked.loadConnection.mockResolvedValue({
            connection: { credentials: saved, provider: "vercel", revision: "revision-1" },
          });
          mocked.confirmCleanup.mockClear();
          mocked.save.mockClear();
          const runningAtSave: number[] = [];
          mocked.save.mockImplementation(async () => {
            runningAtSave.push(running.size);
            return { projectName: "Runner", status: "connected" };
          });

          const status = await put({ ...target, token: "new-token" }).then(
            (response) => response.status,
            (error: unknown) => String(error),
          );

          // Only a token that still reaches the old project can stop what runs there.
          const replaceable = sameTarget || !revoked;
          const retired = mocked.confirmCleanup.mock.calls.map(
            ([input]) => input.connection.revision,
          );
          const correct = replaceable
            ? status === 200 &&
              runningAtSave.join() === "0" &&
              // The cleanup is recorded for the connection that owned the sandboxes.
              retired.join() === "revision-1"
            : status === 409 && runningAtSave.length === 0 && running.size === sandboxCount;
          if (!correct) {
            wrong.push({ retired, revoked, runningAtSave, sandboxCount, status, target });
          }
        }
      }
    }
    expect(wrong, JSON.stringify(wrong.slice(0, 5), null, 1)).toEqual([]);
  });
});

/** Ways a check of well-formed credentials ends without an answer from Vercel. */
const unfinishedCheck = fc.record({
  detail: fc.string({ maxLength: 40 }).map((text) => `${PROVIDER_TEXT} ${text}`),
  kind: fc.constantFrom("network", "status", "list network", "list status"),
  // 401, 403 and 404 are answers: Vercel refused the token or does not know the project.
  status: fc
    .oneof(fc.constantFrom(400, 429, 500, 502, 503, 504), fc.integer({ max: 599, min: 400 }))
    .filter((status) => ![401, 403, 404].includes(status)),
});
type UnfinishedCheck = typeof unfinishedCheck extends fc.Arbitrary<infer Value> ? Value : never;

async function vercelProject({ detail, kind, status }: UnfinishedCheck) {
  if (kind === "network") throw new TypeError(detail);
  if (kind === "status") return new Response(detail, { status });
  return Response.json({ name: "Runner" });
}

function vercelSandboxList({ detail, kind, status }: UnfinishedCheck) {
  mocked.listVercel.mockRejectedValue(
    kind === "list status"
      ? Object.assign(new Error(detail), { response: new Response(detail, { status }) })
      : new TypeError(detail),
  );
}

const credentials = { projectId: "prj_1", teamId: "team_1", token: "new-token" };

describe("a Vercel check that could not finish", () => {
  // Fix: ee78d945 (#1269)
  it("is answered with one fixed code and none of the provider's text", async () => {
    const codes = new Set<string>();
    await fc.assert(
      fc.asyncProperty(unfinishedCheck, async (failure) => {
        vi.stubGlobal("fetch", () => vercelProject(failure));
        vercelSandboxList(failure);

        const response = await put(credentials);

        expect(response.status).toBe(400);
        const body = await response.text();
        expect(body).not.toContain(PROVIDER_TEXT);
        codes.add(body);
        expect([...codes]).toHaveLength(1);
        expect(mocked.save).not.toHaveBeenCalled();
      }),
    );
  });

  // Fix: ee78d945 (#1269)
  it("is shown in the settings form as a retry, not as wrong connection details", async () => {
    await fc.assert(
      fc.asyncProperty(unfinishedCheck, async (failure) => {
        vercelSandboxList(failure);
        const saves: Array<Promise<Response>> = [];
        vi.stubGlobal("fetch", (input: Request | string | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if (url === saveUrl) {
            const save = put(JSON.parse(String(init?.body)) as VercelSandboxCredentials);
            saves.push(save);
            return save;
          }
          // The token lookup that fills the team menu is not under test.
          if (url.startsWith(saveUrl)) return new Promise(() => undefined);
          return vercelProject(failure);
        });
        render(
          <OverlayProvider>
            <SandboxProviderSection
              canManage
              onSettingsChange={() => undefined}
              setFlashMessage={() => undefined}
              settings={{
                activeProvider: "vercel",
                connections: { daytona: null, e2b: null, vercel: null },
                enabledProviders: ["vercel", "e2b", "daytona"],
                revision: 1,
                updatedAt: null,
              }}
              variant="onboarding"
              workspaceId={workspaceId}
            />
          </OverlayProvider>,
        );
        try {
          fireEvent.click(screen.getByRole("radio", { name: /Vercel Sandbox/ }));
          fireEvent.change(await screen.findByLabelText("Vercel token"), {
            target: { value: credentials.token },
          });
          fireEvent.click(screen.getByRole("button", { name: "Enter IDs instead" }));
          fireEvent.change(screen.getByLabelText("Team ID"), { target: { value: "team_1" } });
          fireEvent.change(screen.getByLabelText("Project ID"), { target: { value: "prj_1" } });
          fireEvent.click(screen.getByRole("button", { name: "Connect Vercel Sandbox" }));
          expect(saves).toHaveLength(1);
          await act(async () => void (await saves[0]));

          const shown = document.body.textContent;
          expect(shown).toMatch(/couldn’t reach Vercel.*Try again/);
          expect(shown).not.toContain("Check the connection details");
          expect(shown).not.toContain(PROVIDER_TEXT);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 12 },
    );
  });
});
