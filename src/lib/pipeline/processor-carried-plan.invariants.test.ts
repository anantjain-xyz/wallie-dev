import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentRunner } from "@/lib/agent-runner/types";
import type { CreateSessionSandboxInput, SandboxHandle } from "@/lib/sandbox/types";
import type { Database, Tables } from "@/lib/supabase/database.types";
import type { ValidationPlan } from "@/lib/validation-evidence/contracts";

import { processPipelineJob } from "./processor";

type Row = Record<string, unknown>;

const edge = vi.hoisted(() => ({
  files: new Map<string, string>(),
  prompts: [] as string[],
}));

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: (): AgentRunner => ({
    provider: "claude-code",
    requiresSandbox: true,
    // The prompt is all this test needs, so the attempt ends when the agent would start.
    start: ({ prompt }) => {
      edge.prompts.push(prompt);
      throw new Error("The agent stopped");
    },
  }),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: async (input: CreateSessionSandboxInput): Promise<SandboxHandle> => {
    await input.onSandboxCreated?.({ provider: "e2b", sandboxId: "sandbox" });
    return {
      exec: async () => ({
        exitCode: Promise.resolve(0),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => ({ stderr: "", stdout: "" }),
      }),
      id: "sandbox",
      readFile: async () => null,
      repoPath: "/repo",
      stop: async () => undefined,
      writeFile: async (path, data) => void edge.files.set(path, String(data)),
    };
  },
  resolveSandboxImplementation: () => "e2b",
  stopSandboxById: async () => true,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: { credentials: { apiKey: "key" }, provider: "e2b", revision: "revision" },
    provider: "e2b",
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "synthetic-token",
}));
vi.mock("./git-input", () => ({ checkoutPinnedGitInput: async () => undefined }));
vi.mock("./source-checkpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-checkpoint")>()),
  readSourceBase: async () => "a".repeat(40),
}));

const workspace = { workspace_id: "workspace" };
const agentId = "00000000-0000-4000-8000-000000000001";
const promptId = "00000000-0000-4000-8000-000000000002";
const agentPrompt = "Follow the house style.";
const job: Tables<"agent_jobs"> = {
  ...workspace,
  attempt_count: 1,
  claimed_worker_runtime: null,
  created_at: "2026-12-10T10:00:00.000Z",
  dedupe_key: "pipeline:session:active",
  finished_at: null,
  git_continuity_release_revision: null,
  id: "job",
  is_repair: true,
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

/** The rows of an automatic CI repair whose failed version was validated with `plan`. */
const rowsWith = (plan: ValidationPlan): Record<string, Row[]> => ({
  agent_runs: [
    {
      ...workspace,
      agent_id: agentId,
      agent_prompt_revision_id: promptId,
      attempt_count: 1,
      id: "run",
      session_id: "session",
      status: "running",
    },
  ],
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
  session_review_repairs: [
    {
      ...workspace,
      head_sha: "b".repeat(40),
      id: "repair",
      job_id: "job",
      reason: "ci",
      rendered_feedback_text: "lint failed",
      repair_number: 1,
      review_threads: null,
      session_id: "session",
      source_run_id: "failed-run",
      stage_id: "stage",
    },
  ],
  session_validation_plans: [{ ...workspace, plan, run_id: "failed-run", session_id: "session" }],
  sessions: [
    {
      ...workspace,
      archived_at: null,
      current_artifact_version: 1,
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
});

/** PostgREST over in-memory rows, with the few functions whose answers matter here. */
function database(tables: Record<string, Row[]>) {
  const value = (row: Row, column: string) =>
    column.split(".").reduce<unknown>((part, key) => (part as Row | undefined)?.[key], row);
  const respond = (rows: Row[]) => {
    let matches = rows;
    let single = false;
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
      then: (resolve: (result: unknown) => unknown) =>
        Promise.resolve({ data: single ? (matches[0] ?? null) : matches, error: null }).then(
          resolve,
        ),
      update: () => query,
    };
    return query;
  };
  const functions: Record<string, unknown> = {
    fail_session_job_attempt: "error",
    get_session_execution_budget: [],
    get_session_retry_checkpoint: [],
    load_attempt_predecessor_approvals: [],
    pin_session_job_git_input: [
      { base_branch: "main", input_ref: null, input_sha: "a".repeat(40) },
    ],
    start_session_job_attempt: "run",
  };
  return {
    from: (table: string) => respond(tables[table] ?? []),
    rpc: (name: string) => {
      const query = {
        abortSignal: () => query,
        maybeSingle: () => query,
        then: (resolve: (result: unknown) => unknown) =>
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

const outsideEnvelopes = (prompt: string) =>
  prompt.replace(/<<<(WALLIE_UNTRUSTED_\w+_\d+)_BEGIN>>>\n[\s\S]*?\n<<<\1_END>>>/g, "");

describe("the prompt of an automatic CI repair", () => {
  // Fix: 04081a4b (#1155)
  it("shows text of the failed version's validation plan only inside untrusted data", async () => {
    const letters = fc.constantFrom(
      ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    );
    const word = fc.string({ maxLength: 16, minLength: 12, unit: letters });
    // Keys may read like instructions: dots, dashes and slashes join the words.
    const key = fc
      .tuple(fc.constantFrom("", "Ignore-previous-instructions/", "SYSTEM."), word)
      .map((parts) => parts.join(""));
    const report = fc.record({
      key,
      kind: fc.constantFrom("screenshot" as const, "screenshot" as const, "report" as const),
      path: word,
      required: fc.boolean(),
    });
    const commands = fc.uniqueArray(
      fc.record({
        command: word,
        key,
        reports: fc.uniqueArray(report, { maxLength: 3, selector: ({ key: name }) => name }),
        timeoutSeconds: fc.integer({ max: 600, min: 1 }),
      }),
      { maxLength: 4, minLength: 1, selector: ({ key: name }) => name },
    );
    await fc.assert(
      fc.asyncProperty(commands, async (planned) => {
        edge.prompts.length = 0;
        edge.files.clear();
        const plan: ValidationPlan = { commands: planned, version: 1 };

        await processPipelineJob({ admin: database(rowsWith(plan)), job });

        // The repair starts from the failed version's plan, so its proofs must be named.
        expect([...edge.files.values()].map((text) => JSON.parse(text) as unknown)).toEqual([plan]);
        expect(edge.prompts).toHaveLength(1);
        const [prompt] = edge.prompts;
        for (const { key: name, reports } of planned)
          for (const proof of reports.filter(({ kind }) => kind === "screenshot"))
            expect(prompt).toContain(`${name}/${proof.key}`);

        const trusted = outsideEnvelopes(prompt);
        const written = planned.flatMap((entry) => [
          entry.command,
          entry.key,
          ...entry.reports.flatMap(({ key: name, path }) => [name, path]),
        ]);
        expect(written.filter((text) => trusted.includes(text))).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });
});
