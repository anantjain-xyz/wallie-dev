import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { replaySha256 } from "@/lib/factory-benchmarks/replay-contracts";
import { compiledFactoryDefinitionSchema } from "@/lib/factory-definitions/schema";
import { serializeFactoryDefinition } from "@/lib/factory-definitions/serialization";
import type { Database } from "@/lib/supabase/database.types";

import { loadAgentDetail, loadAgentsList } from "./agent-pages-data";

vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: vi.fn(),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: vi.fn(),
  loadAuthenticatedWorkspaceContext: vi.fn(),
}));

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
const id = (kind: number, n: number) =>
  `5520000${kind}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const workspaceId = id(0, 1);
const factoryId = id(0, 2);
const agentId = id(1, 1);
const otherAgentId = id(1, 2);
const tenant = { workspace_id: workspaceId, factory_id: factoryId };

/** Answers the loader's PostgREST calls from rows in memory. */
function database(tables: Tables) {
  function query(table: string) {
    let rows = [...(tables[table] ?? [])];
    const keep = (test: (row: Row) => boolean) => {
      rows = rows.filter(test);
      return builder;
    };
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => keep((row) => row[column] === value),
      lt: (column: string, value: number) => keep((row) => Number(row[column]) < value),
      in: (column: string, values: unknown[]) => keep((row) => values.includes(row[column])),
      order(column: string, options?: { ascending?: boolean; referencedTable?: string }) {
        if (options?.referencedTable) return builder;
        const direction = options?.ascending === false ? -1 : 1;
        rows.sort((a, b) =>
          String(a[column]) === String(b[column]) ? 0 : direction * compare(a[column], b[column]),
        );
        return builder;
      },
      limit(count: number, options?: { referencedTable?: string }) {
        if (!options?.referencedTable) rows = rows.slice(0, count);
        return builder;
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return builder;
  }
  return { from: query } as unknown as SupabaseClient<Database>;
}
function compare(a: unknown, b: unknown) {
  return typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : 1;
}

function scopeOver(tables: Tables): Parameters<typeof loadAgentDetail>[0] {
  return {
    workspaceId,
    factory: { id: factoryId, name: "Release", isDefault: true, status: "active" },
    supabase: database(tables),
    canEditDefinition: false,
    canEditPrompt: false,
  };
}

function definitionRow(number: number, pin?: { agentId: string; promptRevisionId: string }) {
  const { definitionJson, canonicalDigest } = serializeFactoryDefinition(
    compiledFactoryDefinitionSchema.parse({
      schemaVersion: 1,
      kind: "serial",
      pipelineId: id(2, 1),
      repositoryId: id(2, 2),
      sandboxProvider: "vercel",
      agent: {
        provider: "codex",
        model: "gpt-5.6-sol",
        effort: null,
        concurrencyLimit: 1,
        stallTimeoutMs: 120_000,
        maxRetries: 1,
        maxTurns: 5,
      },
      ...(pin
        ? {
            implementationAgent: {
              ...pin,
              promptMd: "Pinned",
              promptSha256: replaySha256("Pinned"),
            },
          }
        : {}),
      executionPolicyRevisionId: null,
      deliveryPolicyRevisionId: null,
      skillIds: [],
      toolIds: [],
      operatingRulesMd: "",
      operatingRuleStageIds: [],
      stages: [
        {
          id: id(2, 3),
          slug: "build",
          name: "Build",
          description: "",
          promptTemplateMd: "{{session.prompt}}",
          anyoneCanApprove: false,
          approverMemberIds: [],
          previousStageIds: [],
        },
      ],
    }),
  );
  return {
    ...tenant,
    id: id(4, number),
    definition_json: definitionJson,
    canonical_digest: canonicalDigest,
  };
}

const agents = (isDefault: boolean) =>
  [
    { id: agentId, name: "Release", slug: "release", is_default: isDefault },
    { id: otherAgentId, name: "Other", slug: "other", is_default: !isDefault },
  ].map((agent) => ({ ...tenant, ...agent, factory_agent_prompt_revisions: [] }));
const promptRevision = (agent: string, number: number) => ({
  ...tenant,
  id: id(agent === agentId ? 5 : 6, number),
  agent_id: agent,
  revision_number: number,
  prompt_md: `Prompt ${number}`,
  prompt_sha256: replaySha256(`Prompt ${number}`),
  created_at: "2026-11-14T00:00:00Z",
});

describe("the prompt revision an agent page calls published", () => {
  // The page lists 20 revisions, so half of these histories do not fit on it.
  const histories = fc.integer({ min: 1, max: 45 }).chain((length) =>
    fc.record({
      length: fc.constant(length),
      pinned: fc.oneof(
        fc.constantFrom("unpinned" as const, "other agent" as const),
        fc.constantFrom(1, length),
        fc.integer({ min: 1, max: length }),
      ),
      isDefault: fc.boolean(),
      requested: fc.option(fc.integer({ min: 1, max: length }), { nil: undefined }),
      before: fc.option(fc.integer({ min: 2, max: 46 }), { nil: undefined }),
    }),
  );
  function load({
    length,
    pinned,
    isDefault,
    requested,
    before,
  }: typeof histories extends fc.Arbitrary<infer T> ? T : never) {
    const pin =
      pinned === "unpinned"
        ? undefined
        : pinned === "other agent"
          ? { agentId: otherAgentId, promptRevisionId: id(6, 1) }
          : { agentId, promptRevisionId: id(5, pinned) };
    return loadAgentDetail(
      scopeOver({
        factory_agents: agents(isDefault),
        factory_agent_prompt_revisions: [
          ...Array.from({ length }, (_, index) => promptRevision(agentId, index + 1)),
          promptRevision(otherAgentId, 1),
        ],
        factory_definition_activations: [
          { ...tenant, activation_number: 1, revision_id: id(4, 1) },
        ],
        factory_definition_revisions: [definitionRow(1, pin)],
      }),
      { agentId, before, revisionId: requested ? id(5, requested) : undefined },
    );
  }
  const inUse = ({ pinned, isDefault }: { pinned: number | string; isDefault: boolean }) =>
    typeof pinned === "number" ? pinned : pinned === "unpinned" && isDefault ? 1 : null;

  // Fix: b314dfbd (#820)
  it("is the pinned one, or revision 1 of an unpinned default agent, wherever it is in the history", async () => {
    await fc.assert(
      fc.asyncProperty(histories, async (history) => {
        const page = await load(history);
        expect(page?.publishedPrompt?.revision_number ?? null).toBe(inUse(history));
        expect(page?.bindings === null).toBe(inUse(history) === null);
      }),
    );
  });

  // Fix: b314dfbd (#820)
  it("is the one shown first when the URL names neither a revision nor an older page", async () => {
    await fc.assert(
      fc.asyncProperty(histories, async (history) => {
        const page = await load({ ...history, before: undefined, requested: undefined });
        expect(page?.selected?.revision_number).toBe(inUse(history) ?? history.length);
      }),
    );
  });
});

describe("agent pages when the live factory definition cannot be read", () => {
  // Fix: b314dfbd (#820)
  it("fail, and report nothing published only when the factory has no activation", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.boolean(), { maxLength: 5 }),
        fc.boolean(),
        async (readable, isDefault) => {
          const scope = scopeOver({
            factory_agents: agents(isDefault),
            factory_agent_prompt_revisions: [promptRevision(agentId, 1)],
            factory_definition_activations: readable.map((_, index) => ({
              ...tenant,
              activation_number: index + 1,
              revision_id: id(4, index + 1),
            })),
            factory_definition_revisions: readable.flatMap((visible, index) =>
              visible ? [definitionRow(index + 1)] : [],
            ),
          });
          const [detail, list] = await Promise.all([
            loadAgentDetail(scope, { agentId }).then(
              (page) => page?.releaseNumber,
              () => "failed",
            ),
            loadAgentsList(scope, {}).then(
              (page) => page.releaseNumber,
              () => "failed",
            ),
          ]);
          const expected =
            readable.length === 0 ? null : readable.at(-1) ? readable.length : "failed";
          expect({ detail, list }).toEqual({ detail: expected, list: expected });
        },
      ),
    );
  });
});
