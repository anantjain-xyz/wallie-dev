import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LINEAR_STATUS_MAPPINGS } from "@/lib/linear-routing/contracts";

const mocks = vi.hoisted(() => ({ observations: vi.fn(), runConfig: vi.fn() }));
vi.mock("@/lib/linear-routing/observations", async (original) => ({
  ...(await original<typeof import("@/lib/linear-routing/observations")>()),
  fetchLinearStateObservations: mocks.observations,
}));
vi.mock("@/lib/pipeline/cancel", () => ({ cleanupSessionWorkReceipt: vi.fn() }));
vi.mock("@/lib/wallie/service", () => ({ resolveQueuedRunConfig: mocks.runConfig }));
vi.mock("@/lib/secrets/crypto", () => ({ decryptSecretValue: () => "key" }));

import { reconcileLinearState } from "./reconciler";

const at = "2026-10-02T00:00:00Z";
const slug = fc.constantFrom("build", "plan", "fix", "ship", "land");
const factories = ["factory-1", "factory-2", "factory-3", "factory-4"];
// null is a factory without a routing row. Published factories also record the stage's ID.
const routing = fc.option(
  fc.record({ rework: slug, land: fc.option(slug), published: fc.boolean() }),
);
const linked = fc.record({
  factory: fc.nat({ max: factories.length - 1 }),
  status: fc.constantFrom("Rework", "Merging", "Todo"),
});

/** Answers each table read the reconciler makes, whatever filters it adds. */
function adminWith(tables: Record<string, unknown[]>) {
  return {
    from(table: string) {
      const rows = tables[table];
      const answer = { data: rows, error: null };
      const builder: Record<string, unknown> = {
        maybeSingle: async () => ({ data: rows[0], error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(answer).then(resolve),
      };
      for (const filter of ["select", "neq", "is", "in", "order", "limit", "eq", "gt"]) {
        builder[filter] = () => builder;
      }
      builder.upsert = async () => ({ error: null });
      return builder;
    },
    rpc: async (name: string) => ({
      data: [
        name.endsWith("_transition")
          ? { outcome: "routed", job_ids: [], run_ids: [] }
          : { after_session_id: null, generation: 0, occurrence_count: 0 },
      ],
      error: null,
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the stage a Linear status starts", () => {
  // Fix: 82ce0172 (#1213)
  it("comes from the routing of the session's own factory, or from the defaults", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(routing, routing, routing, routing),
        fc.array(linked, { minLength: 1, maxLength: 8 }),
        async (routes, links) => {
          mocks.runConfig.mockReset();
          mocks.runConfig.mockResolvedValue({
            modelName: "m",
            modelProvider: "codex",
            runType: "project",
          });
          mocks.observations.mockImplementation(
            async (_key: string, issues: string[]) =>
              new Map(
                issues.map((issue) => [
                  issue,
                  {
                    issueId: issue,
                    issueUpdatedAt: at,
                    projectId: null,
                    spanId: `span-${issue}`,
                    startedAt: at,
                    stateId: "state",
                    statusName: links[Number(issue)].status,
                    teamId: "team",
                  },
                ]),
              ),
          );
          const admin = adminWith({
            factory_linear_stage_routing: routes.flatMap((route, index) =>
              route
                ? [
                    {
                      factory_id: factories[index],
                      land_stage_id:
                        route.published && route.land ? `${index}-${route.land}` : null,
                      land_stage_slug: route.land,
                      rework_stage_id: route.published ? `${index}-${route.rework}` : null,
                      rework_stage_slug: route.rework,
                    },
                  ]
                : [],
            ),
            sessions: links.map((link, index) => ({
              execution_exhausted_at: null,
              factory_id: factories[link.factory],
              id: String(index),
              linear_issue_id: String(index),
              phase_status: "awaiting_review",
              updated_at: at,
              workspace_id: "workspace",
            })),
            linear_observed_statuses: [],
            workspace_linear_routing: [
              { status_mappings: DEFAULT_LINEAR_STATUS_MAPPINGS, updated_at: at },
            ],
            workspace_secrets: [{ encrypted_value: "secret", workspace_id: "workspace" }],
          });

          const result = await reconcileLinearState(admin as never);
          expect(result.checked).toBe(links.length);

          const started = new Map(
            mocks.runConfig.mock.calls.map(([, session, options]) => [session.id, options.stage]),
          );
          links.forEach((link, index) => {
            const route = routes[link.factory] ?? { land: null, published: false, rework: "build" };
            const target =
              link.status === "Rework"
                ? route.rework
                : link.status === "Merging"
                  ? route.land
                  : null;
            const stage = route.published
              ? { stageId: `${link.factory}-${target}` }
              : { stageSlug: target };
            expect(started.get(String(index))).toEqual(target ? stage : undefined);
          });
        },
      ),
    );
  });
});
