import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
vi.mock("@/lib/factory-benchmarks/inference-connections", () => ({
  readBenchmarkInferenceConnections: async () => ({
    ok: true,
    connections: [
      {
        provider: BENCHMARK_INFERENCE_PROVIDERS.openai,
        connection: { id: "63900000-0000-4000-8000-000000000001" },
      },
    ],
  }),
}));

import { BENCHMARK_INFERENCE_PROVIDERS } from "@/lib/factory-benchmarks/inference-providers";

import { firstSharedPair, loadQualificationChoices } from "./improvement-qualification-choices";

const suites = [
  { id: "targeted-a", purpose: "regression" },
  { id: "targeted-b", purpose: "regression" },
  { id: "holdout-a", purpose: "holdout" },
];

it("opens with a targeted and held-out pair that shares a runtime", () => {
  expect(
    firstSharedPair(suites, {
      "targeted-a": ["runtime-1"],
      "targeted-b": ["runtime-2"],
      "holdout-a": ["runtime-2"],
    }),
  ).toEqual({ targeted: "targeted-b", holdout: "holdout-a" });
});

it("is not ready when no pair shares a runtime", () => {
  expect(
    firstSharedPair(suites, {
      "targeted-a": ["runtime-1"],
      "targeted-b": ["runtime-1"],
      "holdout-a": ["runtime-2"],
    }),
  ).toBeNull();
});

type Suite = { name: string; purposes: string[]; revisedAt: number };

/** One factory's suites, each with its purpose at every revision; one runtime covers them all. */
function scopeWith(suites: Suite[]) {
  const profileReads: string[] = [];
  const revisions = suites.map(({ name, purposes, revisedAt }) =>
    purposes.map((purpose, index) => ({
      id: `${name}-r${index + 1}`,
      suite_id: name,
      name,
      purpose,
      revision_number: index + 1,
      created_at: new Date(revisedAt - (purposes.length - 1 - index)).toISOString(),
    })),
  );
  const supabase = createClient<Database>("https://choices.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, searchParams } = new URL(String(input));
        switch (pathname.replace("/rest/v1/", "")) {
          case "factory_benchmark_suites": {
            const embedded = "factory_benchmark_suite_revisions";
            expect(searchParams.get(`${embedded}.order`)).toBe("revision_number.desc");
            const limit = Number(searchParams.get(`${embedded}.limit`));
            const [column, direction] = searchParams.get("order")!.split(/[.,]/);
            const after = searchParams.get("id")?.replace(/^gt\./, "");
            const rows = revisions
              .map((all) => ({
                id: all[0]!.suite_id,
                created_at: all[0]!.created_at,
                [embedded]: [...all].reverse().slice(0, limit),
              }))
              .filter(({ id }) => !after || id > after)
              .sort((a, b) => {
                const [x, y] = column === "id" ? [a.id, b.id] : [a.created_at, b.created_at];
                return (x < y ? -1 : x > y ? 1 : 0) * (direction === "desc" ? -1 : 1);
              });
            // PostgREST never returns more than 1,000 rows, whatever the limit.
            return Response.json(rows.slice(0, Math.min(Number(searchParams.get("limit")), 1000)));
          }
          case "factory_benchmark_replay_policy_revisions":
            return Response.json([{ id: "policy", revision_number: 1 }]);
          case "factory_scorer_revisions":
            return Response.json([{ id: "scorer", revision_number: 1, scorer: { name: "Tests" } }]);
          case "rpc/list_factory_benchmark_axis_profiles":
            profileReads.push(JSON.parse(String(init?.body)).p_suite_revision_id);
            return Response.json(
              [base, candidate].map(({ revisionId, digest }) => ({
                id: "runtime",
                definition_id: revisionId,
                definition_digest: digest,
                model_key: "openai/gpt-5.4-2026-03-05",
                harness: "codex",
                worker_runtime: "workerd",
                toolchain: "node",
                unavailable_reason: null,
              })),
            );
          default:
            throw new Error(`Unexpected ${pathname}`);
        }
      },
    },
  });
  const scope = { workspaceId: "workspace", factoryId: "factory", supabase };
  return {
    profileReads,
    scope: scope as unknown as Parameters<typeof loadQualificationChoices>[0],
  };
}

const base = { revisionId: "base", digest: "a" };
const candidate = { revisionId: "candidate", digest: "b" };
const now = Date.UTC(2026, 11, 1);
/** Suites of one purpose; a higher index was revised longer ago. */
const suitesOf = (purpose: string, count: number, age = 0): Suite[] =>
  Array.from({ length: count }, (_, index) => ({
    name: `${purpose}-${index}`,
    purposes: [purpose],
    revisedAt: now - (age + index) * 1000,
  }));

async function offered(suites: Suite[]) {
  const { scope, profileReads } = scopeWith(suites);
  const result = await loadQualificationChoices(scope, { base, candidate });
  if (result.kind !== "ready") throw new Error(result.reason);
  expect(profileReads).toHaveLength(result.choices.suites.length);
  return result.choices.suites.map(({ value }) => value);
}

it.each([
  ["regression", "holdout"],
  ["holdout", "regression"],
])("offers the only suite of a purpose behind many newer %s suites", async (many, only) => {
  const names = await offered([...suitesOf(many, 20), ...suitesOf(only, 1, 100)]);
  expect(names).toHaveLength(12);
  expect(names.at(-1)).toBe(`${only}-0-r1`);
});

it("shares the twelve places between the purposes when both have many suites", async () => {
  const names = await offered([...suitesOf("regression", 20), ...suitesOf("holdout", 20, 100)]);
  expect(names).toEqual([
    ...suitesOf("regression", 6).map(({ name }) => `${name}-r1`),
    ...suitesOf("holdout", 6).map(({ name }) => `${name}-r1`),
  ]);
});

it("finds a held-out suite behind hundreds of revisions of another suite", async () => {
  const busy = {
    name: "busy",
    purposes: Array.from({ length: 250 }, () => "regression"),
    revisedAt: now,
  };
  expect(await offered([busy, ...suitesOf("holdout", 1, 100)])).toEqual([
    "busy-r250",
    "holdout-0-r1",
  ]);
});

it("finds a held-out suite created before a thousand targeted suites", async () => {
  const names = await offered([...suitesOf("regression", 1_000), ...suitesOf("holdout", 1, 2_000)]);
  expect(names).toHaveLength(12);
  expect(names.at(-1)).toBe("holdout-0-r1");
});

it("uses the purpose of a suite's newest revision", async () => {
  const { scope } = scopeWith([
    ...suitesOf("regression", 1),
    { name: "moved", purposes: ["holdout", "regression"], revisedAt: now },
  ]);
  expect(await loadQualificationChoices(scope, { base, candidate })).toEqual({
    kind: "blocked",
    reason: "Qualification needs two benchmark suites: one targeted and one held-out.",
  });
});
