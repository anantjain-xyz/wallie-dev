import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadRunInspectorData } from "@/features/wallie/run-inspector-data";

const mocks = vi.hoisted(() => ({ context: vi.fn(), catalog: vi.fn(), factories: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/features/workspaces/authenticated-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/workspaces/authenticated-context")>()),
  loadAuthenticatedWorkspaceContext: mocks.context,
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: mocks.factories,
}));
vi.mock("@/features/wallie/run-catalog", () => ({
  loadWorkspaceRunCatalogItem: mocks.catalog,
  RunCatalogWorkspaceUnavailableError: class extends Error {},
}));

const workspaceId = "4b93c559-0000-4000-8000-000000000001";
const runId = "4b93c559-0000-4000-8000-000000000002";
const factoryId = "4b93c559-0000-4000-8000-000000000003";
const otherFactoryId = "4b93c559-0000-4000-8000-000000000004";
const finished = "2026-11-14T20:00:00Z";
const STATUSES = ["queued", "started", "running", "success", "error", "canceled"] as const;

type Result = { data: unknown; error: { code: string; message: string } | null; status: number };
const empty: Result = { data: null, error: null, status: 200 };

/** Every read answers nothing except the transcript's owner check and its events. */
function database(status: string, events: Result, owner: Partial<Result> = {}) {
  const table = (result: Result) => {
    const promise = Promise.resolve(result);
    const builder: object = new Proxy(
      {},
      {
        get: (_target, property) =>
          property === "then" ? promise.then.bind(promise) : () => builder,
      },
    );
    return builder;
  };
  const ownerRow = {
    run_id: runId,
    attempt_count: 2,
    status,
    transcript_expired_at: null,
  };
  return {
    from: (name: string) => table(name === "agent_run_events" ? events : { ...empty, data: [] }),
    rpc: (name: string) =>
      table(
        name === "list_workspace_run_catalog" ? { ...empty, data: [ownerRow], ...owner } : empty,
      ),
  };
}

function prepare(
  run: { status: (typeof STATUSES)[number]; finishedAt: string | null },
  events: Result = { ...empty, data: [] },
  owner?: Partial<Result>,
) {
  mocks.context.mockResolvedValue({
    currentMember: { id: workspaceId, kind: "human", is_active: true, role: "member" },
    supabase: database(run.status, events, owner),
    workspace: { id: workspaceId, slug: "acme" },
  });
  mocks.catalog.mockResolvedValue({
    id: runId,
    factoryId,
    sessionId: workspaceId,
    sessionNumber: 42,
    attemptCount: 2,
    interrupted: false,
    ...run,
  });
}

const factory = (id: string, status: string, canManage: boolean) => ({ id, status, canManage });

describe("run page data", () => {
  // Fix: 4b93c559 (#819)
  it("offers benchmark capture for a run without recorded context exactly when it finished and the viewer manages its active factory", async () => {
    const viewers = [
      [],
      ...["active", "archived"].flatMap((status) =>
        [true, false].map((canManage) => [factory(factoryId, status, canManage)]),
      ),
      // Managing some other factory gives nothing here.
      [factory(otherFactoryId, "active", true), factory(factoryId, "active", false)],
      [factory(otherFactoryId, "active", true)],
    ];
    for (const status of STATUSES)
      for (const finishedAt of [null, finished])
        for (const factories of viewers) {
          prepare({ status, finishedAt });
          mocks.factories.mockResolvedValue(factories);
          const { canCaptureBenchmark } = await loadRunInspectorData("acme", runId);
          const manages = factories.some(
            (item) => item.id === factoryId && item.status === "active" && item.canManage,
          );
          const over = ["success", "error", "canceled"].includes(status) && finishedAt !== null;
          expect({ status, finishedAt, factories, canCaptureBenchmark }).toEqual({
            status,
            finishedAt,
            factories,
            canCaptureBenchmark: over && manages,
          });
        }
  });

  const failed = (status: number, code: string): Result => ({
    data: null,
    error: { code, message: "read failed" },
    status,
  });
  const transient = fc.oneof(
    fc.constantFrom(0, 502, 503, 504).map((status) => failed(status, "")),
    fc
      .tuple(
        fc.constantFrom(400, 500),
        fc.constantFrom("08000", "08006", "53300", "53400", "57P01", "57P03", "57014"),
      )
      .map(([status, code]) => failed(status, code)),
  );
  const denied = fc.oneof(
    fc.constantFrom(401, 403).map((status) => failed(status, "PGRST301")),
    fc
      .tuple(fc.constantFrom(400, 404), fc.constantFrom("42501", "P0002"))
      .map(([status, code]) => failed(status, code)),
  );
  const run = fc.record({
    status: fc.constantFrom(...STATUSES),
    finishedAt: fc.constant(null),
  });

  // Fix: 4b93c559 (#819)
  it("survives every transient failure of the transcript event read with the rest of the run", async () => {
    await fc.assert(
      fc.asyncProperty(run, transient, async (item, events) => {
        prepare(item, events);
        mocks.factories.mockResolvedValue([factory(factoryId, "active", true)]);
        await expect(loadRunInspectorData("acme", runId)).resolves.toMatchObject({
          transcript: null,
          run: { id: runId, status: item.status },
          skills: expect.anything(),
          artifact: expect.anything(),
        });
      }),
      { numRuns: 60 },
    );
  });

  // Fix: 4b93c559 (#819)
  it("answers not found for every access denial of the transcript's owner check or event read", async () => {
    await fc.assert(
      fc.asyncProperty(run, denied, fc.boolean(), async (item, denial, atOwner) => {
        if (atOwner) prepare(item, undefined, denial);
        else prepare(item, denial);
        mocks.factories.mockResolvedValue([]);
        await expect(loadRunInspectorData("acme", runId)).rejects.toThrow("NOT_FOUND");
      }),
      { numRuns: 60 },
    );
  });
});
