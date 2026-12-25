import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { compileFactoryDefinition } from "@/lib/factory-definitions/compiler";
import type { Database } from "@/lib/supabase/database.types";

import { loadBenchmarkExperimentAxes } from "./experiment-axes";

type Receipt =
  Database["public"]["Functions"]["list_factory_benchmark_axis_profiles"]["Returns"][number];

const id = (suffix: number) => `81000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const workspaceId = id(1);
const pipeline = id(2);
const repository = id(3);
const approver = id(4);

/** Real compiled definitions, each with its own content and so its own digest. */
const contents = ["Plan", "Build", "Review", "Ship"].map((name) => {
  const compiled = compileFactoryDefinition(
    {
      kind: "structured",
      value: {
        schemaVersion: 2,
        kind: "serial",
        pipeline,
        repository,
        sandboxProvider: "vercel",
        agent: {
          provider: "claude_code",
          model: "claude-sonnet-4-6",
          effort: "high",
          concurrencyLimit: 2,
          stallTimeoutMs: 90_000,
          maxRetries: 1,
          maxTurns: 12,
        },
        skills: [],
        scorerRevisionIds: [],
        stages: [
          {
            id: id(5),
            slug: "only",
            name,
            promptTemplateMd: "Make the change.",
            approverMemberIds: [approver],
          },
        ],
      },
    },
    {
      workspaceId,
      factoryId: id(6),
      pipelines: [{ id: pipeline, workspaceId }],
      repositories: [{ id: repository, workspaceId }],
      executionPolicyRevisions: [],
      deliveryPolicyRevisions: [],
      skills: [],
      scorerRevisions: [],
      tools: [],
      approvers: [{ id: approver, workspaceId }],
      sandboxProviders: ["vercel"],
      agentPromptRevisions: [],
    },
  );
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
  return compiled;
});

function database(revisions: object[], receipts: Receipt[]) {
  return createClient<Database>("https://factory.test", "fixture", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (input) => {
        const { pathname } = new URL(String(input));
        if (pathname === "/rest/v1/factory_definition_revisions") return Response.json(revisions);
        if (pathname === "/rest/v1/rpc/list_factory_benchmark_axis_profiles")
          return Response.json(receipts);
        return Response.json([]);
      },
    },
  });
}

const content = fc.nat({ max: contents.length - 1 });
const definitionSlot = fc.nat({ max: 4 });

describe("benchmark comparison choice invariants", () => {
  // Fix: 8810ba7c (#832)
  it("offers a toolchain receipt for a definition only when it was recorded for that definition's verified content", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Each revision's content, and whether the stored text still has its digest.
        fc.array(fc.record({ content, intact: fc.boolean() }), { maxLength: 4 }),
        fc.uniqueArray(
          fc.record({ receipt: fc.nat({ max: 2 }), definition: definitionSlot, content }),
          { maxLength: 10, selector: (row) => `${row.receipt}:${row.definition}:${row.content}` },
        ),
        async (revisions, receipts) => {
          const client = database(
            revisions.map((revision, index) => ({
              id: id(100 + index),
              canonical_digest: contents[revision.content].canonicalDigest,
              definition_json: contents[revision.content].definitionJson.concat(
                revision.intact ? "" : " ",
              ),
              created_at: "2026-11-25T00:00:00+00:00",
            })),
            receipts.map((row) => ({
              id: id(200 + row.receipt),
              definition_id: id(100 + row.definition),
              definition_digest: contents[row.content].canonicalDigest,
              harness: "claude-code",
              harness_model: "claude-sonnet-4-6",
              model_key: "anthropic/claude-sonnet-4-6",
              sandbox_connection_revision: id(300),
              sandbox_provider: "vercel",
              toolchain: "fixture",
              toolchain_digest: "a".repeat(64),
              unavailable_reason: "",
              worker_runtime: "workerd",
            })),
          );
          const { profiles } = await loadBenchmarkExperimentAxes({
            supabase: client,
            admin: client,
            workspaceId,
            factoryId: id(6),
            suiteRevisionId: id(7),
          });
          const offered = profiles.flatMap((profile) =>
            profile.definitionIds.map((definition) => `${profile.id} for ${definition}`),
          );
          const exact = receipts
            .filter(({ definition, content: recorded }) => {
              const revision = revisions.at(definition);
              return revision?.intact && revision.content === recorded;
            })
            .map((row) => `${id(200 + row.receipt)} for ${id(100 + row.definition)}`);
          expect(offered.sort()).toEqual(exact.sort());
        },
      ),
      { numRuns: 150 },
    );
  });
});
