import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SANDBOX_PROVIDER_IDS,
  type CreateSessionSandboxInput,
  type SandboxConnection,
  type SandboxProvider,
} from "@/lib/sandbox/types";
import type { Database, Tables } from "@/lib/supabase/database.types";

import { processPipelineJob } from "./processor";

type Row = Record<string, unknown>;

const edge = vi.hoisted(() => ({
  connection: undefined as unknown,
  createSandbox: undefined as unknown,
}));

vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: (request: CreateSessionSandboxInput) =>
    (edge.createSandbox as (request: CreateSessionSandboxInput) => Promise<never>)(request),
  resolveSandboxImplementation: () => "vercel",
  stopSandboxById: async () => false,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: edge.connection,
    provider: (edge.connection as SandboxConnection).provider,
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "synthetic-token",
}));

const CONNECTIONS = {
  daytona: { credentials: { apiKey: "daytona-key" }, provider: "daytona", revision: "daytona-1" },
  e2b: { credentials: { apiKey: "e2b-key" }, provider: "e2b", revision: "e2b-1" },
  vercel: {
    credentials: { projectId: "prj_1", teamId: "team_1", token: "vercel-token" },
    provider: "vercel",
    revision: "vercel-1",
  },
} satisfies { [Provider in SandboxProvider]: Extract<SandboxConnection, { provider: Provider }> };

const workspace = { workspace_id: "workspace" };
const agentPrompt = "Follow the house style.";
const agentId = "00000000-0000-4000-8000-000000000001";
const promptId = "00000000-0000-4000-8000-000000000002";
const job: Tables<"agent_jobs"> = {
  ...workspace,
  attempt_count: 2,
  claimed_worker_runtime: null,
  created_at: "2026-12-10T10:00:00.000Z",
  dedupe_key: "pipeline:session:active",
  finished_at: null,
  git_continuity_release_revision: null,
  id: "job",
  is_repair: false,
  last_error: null,
  requested_by_member_id: null,
  scheduled_at: null,
  session_id: "session",
  stage_id: "stage",
  stage_name: "Build",
  stage_slug: "build",
  started_at: null,
  status: "running",
  trigger_type: "manual_run",
  updated_at: "2026-12-10T10:00:00.000Z",
};

/** The rows an attempt reads before it asks for a sandbox. */
const ROWS: Record<string, Row[]> = {
  factory_agent_prompt_revisions: [
    {
      ...workspace,
      agent_id: agentId,
      factory_id: "factory",
      id: promptId,
      prompt_md: agentPrompt,
      prompt_sha256: createHash("sha256").update(agentPrompt).digest("hex"),
    },
  ],
  github_installations: [
    { ...workspace, id: "installation", installation_id: 42, suspended: false },
  ],
  github_repositories: [
    {
      ...workspace,
      default_branch: "main",
      factory_id: "factory",
      full_name: "acme/app",
      github_installation_id: "installation",
      github_installations: { ...workspace, suspended: false },
      id: "repository",
      is_archived: false,
    },
  ],
  pipeline_stages: [
    {
      ...workspace,
      approver_member_ids: [],
      archived_at: null,
      description: "",
      id: "stage",
      name: "Build",
      pipeline_id: "pipeline",
      position: 1,
      prompt_template_md: "Build {{session.title}}",
      slug: "build",
    },
  ],
  pipelines: [{ ...workspace, id: "pipeline", operating_rules_md: "" }],
  sessions: [
    {
      ...workspace,
      archived_at: null,
      current_artifact_version: 0,
      current_stage_id: "stage",
      execute_pinned_definition: false,
      factory_id: "factory",
      github_repository_id: "repository",
      id: "session",
      phase_status: "in_progress",
      pipeline_id: "pipeline",
      prompt_md: "Add single sign-on",
      rejection_count: 0,
      title: "Sign-on",
    },
  ],
  workspace_agent_config: [{ ...workspace, key: "agent_provider", value_json: "claude-code" }],
};

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** PostgREST over in-memory rows; an update lands only after `writeTurns` turns. */
function select(rows: Row[], writeTurns: number) {
  let patch: Row | undefined;
  let single = false;
  let matches = rows;
  const value = (row: Row, column: string) =>
    column.split(".").reduce<unknown>((part, key) => (part as Row | undefined)?.[key], row);
  const keep = (test: (row: Row) => boolean) => ((matches = matches.filter(test)), query);
  const query = {
    abortSignal: () => query,
    eq: (column: string, expected: unknown) => keep((row) => value(row, column) === expected),
    in: (column: string, expected: unknown[]) =>
      keep((row) => expected.includes(value(row, column))),
    insert: () => query,
    limit: () => query,
    lt: () => keep(() => false),
    maybeSingle: () => ((single = true), query),
    neq: (column: string, expected: unknown) => keep((row) => value(row, column) !== expected),
    order: () => query,
    select: () => query,
    single: () => ((single = true), query),
    then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
      (async () => {
        if (patch) {
          for (let i = 0; i < writeTurns; i += 1) await turn();
          for (const row of matches) Object.assign(row, patch);
        }
        const copies = matches.map((row) => ({ ...row }));
        return { data: single ? (copies[0] ?? null) : copies, error: null };
      })().then(resolve, reject),
    update: (row: Row) => ((patch = row), query),
  };
  return query;
}

function database(run: Row, writeTurns: number) {
  const functions: Record<string, unknown> = {
    fail_session_job_attempt: "error",
    get_session_execution_budget: [],
    get_session_retry_checkpoint: [],
    load_attempt_predecessor_approvals: [],
    start_session_job_attempt: "run",
  };
  return {
    from: (table: string) =>
      select(table === "agent_runs" ? [run] : (ROWS[table] ?? []), writeTurns),
    rpc: (name: string) => {
      const query = {
        abortSignal: () => query,
        maybeSingle: () => query,
        single: () => query,
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: functions[name] ?? true, error: null }).then(resolve),
      };
      return query;
    },
  } as unknown as SupabaseClient<Database>;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("the run that owns a stage sandbox", () => {
  // Fix: 422f5a04 (#178)
  it("names the sandbox, its provider and its connection before setup starts, for every hosted provider", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SANDBOX_PROVIDER_IDS),
        fc.uuid(),
        fc.nat({ max: 3 }),
        async (provider, sandboxId, writeTurns) => {
          const connection = CONNECTIONS[provider];
          const run: Row = {
            ...workspace,
            agent_id: agentId,
            agent_prompt_revision_id: promptId,
            attempt_count: job.attempt_count,
            id: "run",
            sandbox_id: null,
            session_id: "session",
            status: "running",
          };
          const ownersAtSetup: Row[] = [];
          edge.connection = connection;
          edge.createSandbox = async (request: CreateSessionSandboxInput) => {
            await request.onSandboxCreated?.({ provider, sandboxId });
            // What a worker that dies during clone or install leaves behind.
            ownersAtSetup.push({ ...run });
            throw new Error("The worker died during setup");
          };

          await processPipelineJob({ admin: database(run, writeTurns), job }).catch(
            () => undefined,
          );

          const vercel = provider === "vercel" ? CONNECTIONS.vercel.credentials : null;
          expect(ownersAtSetup).toEqual([
            expect.objectContaining({
              sandbox_connection_revision: connection.revision,
              sandbox_id: sandboxId,
              sandbox_provider: provider,
              sandbox_vercel_project_id: vercel?.projectId ?? null,
              sandbox_vercel_team_id: vercel?.teamId ?? null,
            }),
          ]);
        },
      ),
      { numRuns: 40 },
    );
  });
});
