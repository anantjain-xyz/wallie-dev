import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { compileFactoryDefinition } from "@/lib/factory-definitions/compiler";
import { workflowGraphSchema } from "@/lib/factory-definitions/workflow-schema";
import type { Database } from "@/lib/supabase/database.types";

import { workflowReferencePageSize } from "./authoring-contracts";
import { loadWorkflowEditorChoices } from "./reference-catalog";

type Row = Record<string, unknown> & { id: string };

const id = (kind: number, index: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(index).padStart(12, "0")}`;
const workspaceId = id(1, 1);
const factoryId = id(1, 2);
const primaryRepositoryId = id(1, 3);
const executionPolicyId = id(1, 4);
const primaryGrant = { id: id(1, 5), version: 3 };
const scope = { workspace_id: workspaceId, factory_id: factoryId };

const compiled = compileFactoryDefinition(
  {
    kind: "structured",
    value: {
      kind: "serial",
      schemaVersion: 1,
      pipeline: id(1, 6),
      repository: primaryRepositoryId,
      sandboxProvider: "vercel",
      executionPolicy: executionPolicyId,
      executionGrant: primaryGrant,
      agent: {
        provider: "codex",
        model: "gpt-5.5",
        effort: "high",
        concurrencyLimit: 1,
        stallTimeoutMs: 90_000,
        maxRetries: 1,
        maxTurns: 12,
      },
      stages: [{ id: id(1, 7), slug: "plan", name: "Plan", promptTemplateMd: "Plan." }],
    },
  },
  {
    workspaceId,
    repositories: [{ id: primaryRepositoryId, workspaceId }],
    pipelines: [{ id: id(1, 6), workspaceId }],
    skills: [],
    tools: [],
    executionPolicyRevisions: [{ id: executionPolicyId, workspaceId }],
    deliveryPolicyRevisions: [],
    approvers: [],
    sandboxProviders: ["vercel"],
  },
);
if (!compiled.ok) throw new Error("Invalid factory definition fixture.");
const { definitionJson, canonicalDigest } = compiled;

// More than two pages of each reference. Every seventh one is no longer accessible.
const count = workflowReferencePageSize * 2 + 40;
const indexes = Array.from({ length: count }, (_, index) => index);
const accessible = (index: number) => index % 7 !== 3;
const createdAt = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
const owner = (index: number) => (accessible(index) ? scope : { ...scope, factory_id: id(9, 9) });
const [promptKind, memberKind, profileKind, grantKind, repositoryKind] = [2, 3, 4, 5, 6];

const tables: Record<string, Row[]> = {
  factory_agent_prompt_revisions: indexes.map((index) => ({
    ...owner(index),
    id: id(promptKind, index),
    created_at: createdAt(index),
    revision_number: index + 1,
    factory_agents: { name: `Agent ${index}` },
  })),
  workspace_members: indexes.map((index) => ({
    workspace_id: workspaceId,
    id: id(memberKind, index),
    full_name: `Member ${index}`,
    username: null,
    email: null,
    kind: "human",
    is_active: accessible(index),
  })),
  factory_definition_revisions: indexes.map((index) => ({
    ...owner(index),
    id: id(profileKind, index),
    canonical_digest: canonicalDigest,
    definition_json: definitionJson,
    created_at: createdAt(index),
    factory_definition_activations: [
      { activation_number: index + 1, created_at: createdAt(index) },
    ],
  })),
  factory_execution_grants: indexes.map((index) => ({
    ...scope,
    id: id(grantKind, index),
    version: 1,
    github_repository_id: id(repositoryKind, index),
    execution_policy_revision_id: executionPolicyId,
    revoked_at: accessible(index) ? null : createdAt(index),
    expires_at: "9999-01-01T00:00:00.000Z",
  })),
  github_repositories: [
    { ...scope, id: primaryRepositoryId, full_name: "acme/primary", is_archived: false },
    ...indexes.map((index) => ({
      ...scope,
      id: id(repositoryKind, index),
      full_name: `acme/repo-${index}`,
      is_archived: false,
    })),
  ],
};
const labels = {
  prompts: (index: number) => `Agent ${index} · Revision ${index + 1}`,
  approvers: (index: number) => `Member ${index}`,
  profiles: (index: number) =>
    `Execution profile · Codex gpt-5.5 · acme/primary · Activation ${index + 1} · ${createdAt(index).slice(0, 10)}`,
  writers: (index: number) => `acme/repo-${index} · Grant version 1`,
};

/** A PostgREST stand-in: filters, orders and limits the tables above as the request asks. */
const matchers: Record<string, (value: string, operand: string) => boolean> = {
  eq: (value, operand) => value === operand,
  neq: (value, operand) => value !== operand,
  is: (value, operand) => value === operand,
  gt: (value, operand) => value > operand,
  in: (value, operand) => operand.slice(1, -1).split(",").includes(value),
};
const supabase = createClient<Database>("http://localhost:9999", "test-key", {
  global: {
    fetch: async (input: string | Request | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      let rows = [...(tables[url.pathname.replace("/rest/v1/", "")] ?? [])];
      for (const [column, filter] of url.searchParams) {
        if (["select", "order", "limit"].includes(column) || column.includes(".")) continue;
        const [, operator = "", operand = ""] = /^([a-z]+)\.([\s\S]*)$/.exec(filter) ?? [];
        const matches = matchers[operator];
        if (!matches) throw new Error(`Unsupported filter ${column}=${filter}`);
        rows = rows.filter((row) => matches(String(row[column]), operand));
      }
      const order = (url.searchParams.get("order") ?? "").split(",").filter(Boolean);
      for (const key of order.toReversed()) {
        const [column = "", direction] = key.split(".");
        const sign = direction === "desc" ? -1 : 1;
        rows.sort((a, b) => (String(a[column]) < String(b[column]) ? -sign : sign));
      }
      return Response.json(rows.slice(0, Number(url.searchParams.get("limit") ?? rows.length)));
    },
  },
});

type Pins = Record<keyof typeof labels, number[]>;

/** A saved graph that pins each reference through every kind of field that can hold it. */
function graphWith({ prompts, approvers, profiles, writers }: Pins) {
  const pinnedProfile = (index: number) => ({
    definitionRevisionId: id(profileKind, index),
    definitionDigest: canonicalDigest,
  });
  const half = Math.ceil(profiles.length / 2);
  return workflowGraphSchema.parse({
    schemaVersion: 1,
    kind: "graph",
    entryNodeId: "start",
    nodes: [
      { id: "start", kind: "human-gate", anyoneCanApprove: true, approverMemberIds: [] },
      ...prompts.map((index, position) =>
        position % 3 === 0
          ? {
              id: `n${position}`,
              kind: "review",
              reviewerPromptRevisionId: id(promptKind, index),
              ruleIds: ["scope"],
            }
          : {
              id: `n${position}`,
              kind: position % 3 === 1 ? "agent" : "route",
              agentPromptRevisionId: id(promptKind, index),
            },
      ),
      {
        id: "gate",
        kind: "human-gate",
        anyoneCanApprove: false,
        approverMemberIds: approvers.map((index) => id(memberKind, index)),
      },
    ],
    edges: [],
    grants: [],
    delegationPolicy: {
      maxChildren: 1,
      maxConcurrentChildren: 1,
      maxAttempts: 1,
      maxTotalTokens: 1000,
      maxCostUsd: 1,
      maxTokensPerAttempt: 1000,
      maxCostUsdPerAttempt: 1,
      targets: Object.fromEntries(
        profiles.slice(0, half).map((index, position) => [`t${position}`, pinnedProfile(index)]),
      ),
    },
    routePolicy: {
      maxNodeVisits: 1,
      maxLoopTraversals: 0,
      nodes: Object.fromEntries(
        profiles.slice(half).map((index, position) => [
          `r${position}`,
          {
            minimumConfidence: 0.5,
            allowedDestinationIds: [],
            fallback: { kind: "clarification" },
            foremanProfile: pinnedProfile(index),
          },
        ]),
      ),
    },
    repositorySets: Object.fromEntries(
      writers.map((index, position) => [
        `j${position}`,
        [
          {
            repositoryId: id(repositoryKind, index),
            writerGrant: { id: id(grantKind, index), version: 1 },
            branchEdgeIds: ["e"],
          },
        ],
      ]),
    ),
  });
}

describe("workflow reference catalog invariants", () => {
  // Fix: 25b8f730 (#818)
  it("lists every accessible reference a saved graph pins with its label, wherever it falls in the pages, and leaves the page and cursors alone", async () => {
    const editorScope = { supabase, workspaceId, factoryId };
    const base = {
      activationId: id(1, 8),
      revisionId: id(profileKind, 0),
      digest: canonicalDigest,
    };
    // The unpinned base definition is itself the first accessible profile revision.
    const load = (graph: ReturnType<typeof graphWith> | null) =>
      loadWorkflowEditorChoices(editorScope, base, null, graph);
    const unpinned = await load(null);
    const catalogs = Object.keys(labels) as (keyof typeof labels)[];
    const listedIn = (
      choices: typeof unpinned,
      catalog: keyof typeof labels,
    ): readonly { id: string; label: string }[] => choices[catalog];
    for (const catalog of catalogs) {
      expect(unpinned[catalog]).toHaveLength(workflowReferencePageSize);
      expect(unpinned.nextCursors?.[catalog]).toBeTruthy();
    }

    const kinds = {
      prompts: promptKind,
      approvers: memberKind,
      profiles: profileKind,
      writers: grantKind,
    };
    const pinned = (maxLength: number) =>
      fc.uniqueArray(fc.nat(count - 1), { maxLength, size: "max" });
    await fc.assert(
      fc.asyncProperty(
        fc.record<Pins>({
          prompts: pinned(80),
          approvers: pinned(20),
          profiles: pinned(20),
          writers: pinned(80),
        }),
        async (pins) => {
          const choices = await load(graphWith(pins));
          expect(choices.nextCursors).toEqual(unpinned.nextCursors);
          for (const catalog of catalogs) {
            const page = listedIn(unpinned, catalog).map((choice) => choice.id);
            const listed = listedIn(choices, catalog);
            const expected = new Map(
              pins[catalog]
                .filter(accessible)
                .map((index) => [id(kinds[catalog], index), labels[catalog](index)]),
            );
            expect(listed.slice(0, page.length).map((choice) => choice.id)).toEqual(page);
            expect(
              new Map(
                listed
                  .filter((choice) => expected.has(choice.id))
                  .map((choice) => [choice.id, choice.label]),
              ),
            ).toEqual(expected);
            // Nothing else is added, so a reference that is gone still shows as gone.
            expect(
              listed
                .slice(page.length)
                .map((choice) => choice.id)
                .sort(),
            ).toEqual([...expected.keys()].filter((key) => !page.includes(key)).sort());
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
