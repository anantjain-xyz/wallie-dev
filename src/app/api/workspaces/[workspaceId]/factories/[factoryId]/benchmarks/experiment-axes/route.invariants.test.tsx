// @vitest-environment jsdom
import { createClient } from "@supabase/supabase-js";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BenchmarkComparisonForm } from "@/features/factory-benchmarks/benchmark-comparison-form";
import type {
  BenchmarkAxisCatalog,
  BenchmarkAxisRequest,
} from "@/lib/factory-benchmarks/experiment-axes-contracts";
import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { POST } from "./route";

const id = (part: number) => `8810ba7c-0000-4000-8000-${String(part).padStart(12, "0")}`;
const [workspaceId, factoryId] = [id(1), id(2)];

type FreezeArgs = {
  p_experiment_id: string;
  p_suite_revision_id: string;
  p_policy_revision_id: string;
  p_repetitions: number;
  p_candidates: BenchmarkAxisRequest["candidates"];
};

// The database freezes the toolchains qualified now, and checks a pin only if it is sent one
// (see supabase/tests/benchmark_invariants.sql).
function database(current: Map<string, string>, freeze: (toolchains: string[]) => void) {
  return createClient<Database>("https://comparisons.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const name = new URL(String(input)).pathname.replace("/rest/v1/", "");
        if (name === "factories") return Response.json([{ id: factoryId }]);
        if (name !== "rpc/freeze_factory_benchmark_experiment_axes")
          throw new Error(`Unexpected ${name}`);
        const args = JSON.parse(String(init?.body)) as FreezeArgs;
        const toolchains = args.p_candidates.map(
          ({ qualificationId }) => current.get(qualificationId) ?? "",
        );
        const mismatch = args.p_candidates.some(
          ({ expectedToolchainDigest: pin }, index) =>
            pin !== undefined && pin !== toolchains[index],
        );
        if (mismatch) {
          return Response.json({ code: "PT412", message: "refused" }, { status: 412 });
        }
        freeze(toolchains);
        const trials = 2 * args.p_repetitions;
        return Response.json({
          experimentId: args.p_experiment_id,
          suiteRevisionId: args.p_suite_revision_id,
          policyRevisionId: args.p_policy_revision_id,
          repetitions: args.p_repetitions,
          taskCount: 1,
          candidateCount: 2,
          expectedTrialCount: trials,
          materializedTrialCount: trials,
          eligibleTrialCount: trials,
          ineligibleTrialCount: 0,
        });
      },
    },
  });
}

// Four different toolchains: those the form shows for baseline and candidate, and what each may become.
const digests = fc
  .uniqueArray(fc.constantFrom(..."0123456789abcdef"), { minLength: 4, maxLength: 4 })
  .map((digits) => digits.map((digit) => digit.repeat(64)));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("benchmark comparison form and route", () => {
  // Fix: 8810ba7c (#832)
  it("save a plan with exactly the toolchains the form shows, or no plan if either changed", async () => {
    await fc.assert(
      fc.asyncProperty(digests, async ([baseline, candidate, ...others]) => {
        for (const changed of [[], [0], [1], [0, 1]]) {
          const sides = [baseline, candidate].map((shown, index) => ({
            shown,
            current: changed.includes(index) ? others[index] : shown,
          }));
          let frozen: string[] | null = null;
          const client = database(
            new Map(sides.map(({ current }, index) => [id(20 + index), current])),
            (toolchains) => (frozen = toolchains),
          );
          mocked.createSupabaseAdminClient.mockReturnValue(client);
          mocked.requireWorkspaceAccessById.mockResolvedValue({
            ok: true,
            context: { supabase: client, user: { id: id(3) } },
          });
          vi.stubGlobal("fetch", async (path: string, init: RequestInit) =>
            POST(new Request(`http://localhost${path}`, init), {
              params: Promise.resolve({ workspaceId, factoryId }),
            }),
          );
          const options: BenchmarkAxisCatalog = {
            definitions: ["Plan → Review", "Plan → Validate"].map((label, index) => ({
              id: id(10 + index),
              digest: String(index).repeat(64),
              label,
              isCurrent: index === 0,
            })),
            policies: [{ id: id(4), profile: "blocked", revisionNumber: 1 }],
            profiles: sides.map(({ shown }, index) => ({
              id: id(20 + index),
              modelKey: "openai/gpt-4.1-2025-04-14",
              harness: "codex",
              harnessModel: "gpt-4.1-2025-04-14",
              workerRuntime: "workerd",
              sandboxProvider: "vercel",
              sandboxConnectionRevision: id(5),
              toolchain: `Codex 0.${88 + index}.0`,
              toolchainDigest: shown,
              connectionName: "Benchmark project",
              checkedAt: "2026-11-24T08:00:00Z",
              definitionIds: [id(10 + index)],
              unavailableReason: null,
            })),
            scorerRevisions: [],
          };
          try {
            render(
              <BenchmarkComparisonForm
                {...{ workspaceId, factoryId, options }}
                workspaceSlug="acme"
                suiteId={id(6)}
                suiteRevisionId={id(7)}
                suiteRevisionNumber={1}
                taskCount={1}
                replayableTaskCount={1}
              />,
            );
            const group = within(screen.getByRole("group", { name: "Candidate" }));
            fireEvent.click(group.getByRole("combobox", { name: "Factory revision" }));
            fireEvent.click(screen.getByRole("option", { name: /Plan → Validate/ }));
            fireEvent.click(
              within(group.getByRole("group", { name: "What changes" })).getByRole("button", {
                name: "Several",
              }),
            );
            fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
            const planSaved = () => screen.queryByText("Plan saved. Nothing is running yet.");
            await waitFor(() => expect(planSaved() ?? screen.queryByRole("alert")).toBeTruthy());

            const unchanged = changed.length === 0;
            expect(frozen).toEqual(unchanged ? sides.map(({ shown }) => shown) : null);
            expect(Boolean(planSaved())).toBe(unchanged);
          } finally {
            cleanup();
          }
        }
      }),
      { numRuns: 5 },
    );
  });
});
