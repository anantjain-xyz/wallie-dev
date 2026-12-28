import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { readSandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/readiness";
import type { Database } from "@/lib/supabase/database.types";

import { readFactoryDefinitionCapabilityCheck } from "./capability-checks";
import { compileFactoryDefinition } from "./compiler";
import { factoryConnectionCheckStatus } from "./connection-check-contracts";
import { loadSandboxConnectionFactoryChecks } from "./connection-checks";

const id = (slot: number) => `54300000-0004-4000-8000-${String(slot).padStart(12, "0")}`;
const workspaceId = id(1);
const pipelineId = id(2);
const repositoryId = id(3);
const factoryId = id(4);
const revisionId = id(5);
const connection = { provider: "e2b", revision: id(6) } as const;
const agent = { provider: "claude-code", model: "claude-sonnet-4-6" } as const;
const otherAgent = { provider: "claude-code", model: "claude-opus-4-8" } as const;

const compiled = compileFactoryDefinition(
  {
    kind: "structured",
    value: {
      schemaVersion: 1,
      kind: "serial",
      pipeline: pipelineId,
      repository: repositoryId,
      sandboxProvider: connection.provider,
      agent: { ...agent, concurrencyLimit: 1, stallTimeoutMs: 60_000, maxRetries: 1, maxTurns: 5 },
      stages: [{ id: id(7), slug: "build", name: "Build", anyoneCanApprove: true }],
    },
  },
  {
    workspaceId,
    pipelines: [{ id: pipelineId, workspaceId }],
    repositories: [{ id: repositoryId, workspaceId }],
    executionPolicyRevisions: [],
    deliveryPolicyRevisions: [],
    approvers: [],
    skills: [],
    tools: [],
    sandboxProviders: [connection.provider],
  },
);
if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));

const capabilities = Object.fromEntries(
  ["git", "node", "packageManager", "agentCli", "playwrightPackage", "chromium", "screenshotSmoke"]
    .concat("codexExternalSandbox")
    .map((name) => [name, { detail: "ok", ok: true }]),
);
type Row = Record<string, unknown>;

/** A passed workspace check of the definition's runtime. In a list, later entries started later. */
function check(overrides: Row = {}): Row {
  return {
    agent_model: agent.model,
    agent_provider: agent.provider,
    capabilities,
    error_text: null,
    factory_definition_digest: null,
    github_repository_id: repositoryId,
    sandbox_connection_revision: connection.revision,
    sandbox_provider: connection.provider,
    sandbox_vercel_project_id: null,
    sandbox_vercel_team_id: null,
    status: "success",
    workspace_id: workspaceId,
    ...overrides,
  };
}
const own = { factory_definition_digest: compiled.canonicalDigest };
const other = { agent_model: otherAgent.model };
const replaced = { sandbox_connection_revision: id(8) };

/** Answers the equality, null, order and limit filters of PostgREST from these tables. */
function clientWith(checks: Row[]) {
  const now = Date.now();
  const tables: Record<string, Row[]> = {
    factories: [{ id: factoryId, name: "Alpha", status: "active", is_default: true }],
    factory_definition_activations: [{ activation_number: 1, revision_id: revisionId }],
    factory_definition_revisions: [
      {
        id: revisionId,
        canonical_digest: compiled.ok && compiled.canonicalDigest,
        definition_json: compiled.ok && compiled.definitionJson,
      },
    ],
    factory_definition_drafts: [],
    github_repositories: [{ id: repositoryId, full_name: "acme/app" }],
    workspace_e2b_sandbox_connections: [
      { connection_revision: connection.revision, status: "connected" },
    ],
    sandbox_capability_checks: checks.map((row, index) => ({
      ...row,
      id: id(100 + index),
      checked_at: new Date(now - 60_000 + index).toISOString(),
    })),
  };
  return createClient<Database>("http://localhost:9999", "test-key", {
    global: {
      fetch: async (input: string | Request | URL) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const table = url.pathname.split("/").pop()!;
        let rows = tables[table];
        if (!rows) throw new Error(`Unexpected table ${table}`);
        if (table === "sandbox_capability_checks") {
          for (const [column, filter] of url.searchParams) {
            if (["select", "order", "limit"].includes(column)) continue;
            const [, operator, value] = /^(eq|is)\.(.*)$/.exec(filter)!;
            rows = rows.filter((row) =>
              operator === "is" ? row[column] === null : row[column] === value,
            );
          }
          expect(url.searchParams.get("order")).toMatch(/^checked_at\.desc/);
          rows = rows.toReversed().slice(0, Number(url.searchParams.get("limit")));
        }
        return Response.json(rows);
      },
    },
  });
}

async function readEverywhere(checks: Row[]) {
  const client = clientWith(checks);
  const [run, page, editor] = await Promise.all([
    readSandboxCapabilityCheckState({
      admin: client,
      agent,
      connection,
      definitionDigest: compiled.ok ? compiled.canonicalDigest : "",
      repositoryId,
      workspaceId,
    }),
    loadSandboxConnectionFactoryChecks({ client, workspaceId, provider: connection.provider }),
    readFactoryDefinitionCapabilityCheck({
      admin: client,
      workspaceId,
      target: { kind: "revision", id: revisionId },
    }),
  ]);
  if (!editor.ok) throw new Error(editor.error);
  return {
    run,
    page: factoryConnectionCheckStatus(
      page.factories[0]!.definitions[0]!.runtimes[0]!.latestCheck,
      connection,
    ),
    editor: factoryConnectionCheckStatus(editor.check, connection),
  };
}

describe("the sandbox check of a definition's runtime", () => {
  it.each([
    ["the workspace checked it, then another runtime", [check(), check(other)], "passing"],
    ["only another runtime was checked", [check(other), check({ ...own, ...other })], "never_run"],
    [
      "its own check failed and the workspace's passed",
      [check({ ...own, status: "error" }), check()],
      "failed",
    ],
    [
      "its own check used a replaced connection",
      [check(), check({ ...own, ...replaced })],
      "passing",
    ],
    ["every check used a replaced connection", [check(replaced)], "stale"],
    [
      "another provider's sandbox was checked",
      [check({ sandbox_provider: "daytona" })],
      "never_run",
    ],
    ["another repository was checked", [check({ github_repository_id: id(9) })], "never_run"],
    ["another workspace checked it", [check({ workspace_id: id(9) })], "never_run"],
  ])("reads the same everywhere when %s", async (_name, checks, status) => {
    const { run, page, editor } = await readEverywhere(checks);
    expect({ page, editor }).toEqual({ page: status, editor: status });
    expect(run === "current").toBe(status === "passing");
  });

  it("lets a run start exactly when both pages show a passing check", async () => {
    const row = fc
      .record({
        digest: fc.constantFrom({}, own, { factory_definition_digest: "f".repeat(64) }),
        runtime: fc.constantFrom({}, other, { agent_model: null, agent_provider: null }),
        connection: fc.constantFrom({}, replaced, { sandbox_provider: "daytona" }),
        status: fc.constantFrom("success", "error", "running"),
      })
      .map(({ digest, runtime, connection, status }) =>
        check({ ...digest, ...runtime, ...connection, status }),
      );
    await fc.assert(
      fc.asyncProperty(fc.array(row, { maxLength: 5 }), async (checks) => {
        const { run, page, editor } = await readEverywhere(checks);
        expect({ page: page === "passing", editor: editor === "passing" }).toEqual({
          page: run === "current",
          editor: run === "current",
        });
      }),
    );
  });
});
