import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AgentEvent, AgentRunner, AgentRunnerStartInput } from "@/lib/agent-runner/types";
import type { SandboxHandle } from "@/lib/sandbox/types";
import type { Database, Tables } from "@/lib/supabase/database.types";

import type { SourceCheckpoint } from "./source-checkpoint";

export type Row = Record<string, unknown>;
type Step = { name: string; payload: Row };

/** Rows, the functions the test models and a hook that runs before every call. */
export class InMemoryDatabase {
  readonly storage = new Map<string, Buffer>();

  constructor(
    readonly tables: Record<string, Row[]>,
    private readonly functions: Record<string, (args: Row) => unknown> = {},
    /** Whatever it throws becomes the call's `error`, as PostgREST reports it. */
    private readonly before: (step: Step) => Promise<void> | void = () => undefined,
  ) {}

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }

  get client(): SupabaseClient<Database> {
    const client = {
      from: (table: string) => new TableQuery(this, table),
      rpc: (name: string, args: Row = {}) =>
        new FunctionCall(() =>
          this.run({ name: `rpc ${name}`, payload: args }, () => {
            const implementation = this.functions[name];
            if (!implementation) throw new Error(`The test does not model ${name}().`);
            return implementation(args);
          }),
        ),
      storage: {
        from: () => ({
          upload: (path: string, bytes: Buffer) =>
            this.run({ name: "upload", payload: { path } }, () => {
              this.storage.set(path, Buffer.from(bytes));
              return { path };
            }),
        }),
      },
    };
    return client as unknown as SupabaseClient<Database>;
  }

  async run(step: Step, work: () => unknown): Promise<{ data: unknown; error: unknown }> {
    try {
      await this.before(step);
    } catch (error) {
      return { data: null, error };
    }
    return { data: work(), error: null };
  }
}

class FunctionCall implements PromiseLike<{ data: unknown; error: unknown }> {
  constructor(private readonly call: () => Promise<{ data: unknown; error: unknown }>) {}

  abortSignal(): this {
    return this;
  }

  then<A, B>(
    resolve?: ((value: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.call().then(resolve, reject);
  }
}

const columnValue = (row: Row, column: string): unknown =>
  column.split(".").reduce<unknown>((value, key) => (value as Row | undefined)?.[key], row);

/** The subset of PostgREST filters the pipeline uses. It runs when awaited, like the real one. */
class TableQuery extends FunctionCall {
  private action: { kind: "select" | "insert" | "update"; values: Row } = {
    kind: "select",
    values: {},
  };
  private readonly filters: Array<(row: Row) => boolean> = [];
  private sort: { ascending: boolean; column: string } | undefined;
  private first = 0;
  private max = Infinity;
  private oneRow: "required" | "optional" | undefined;

  constructor(database: InMemoryDatabase, table: string) {
    super(async () => {
      const result = await database.run(
        { name: `${this.action.kind} ${table}`, payload: this.action.values },
        () => {
          const { kind, values } = this.action;
          if (kind === "insert") {
            database.rows(table).push({ ...values });
            return null;
          }
          let rows = database.rows(table).filter((row) => this.filters.every((test) => test(row)));
          if (kind === "update") for (const row of rows) Object.assign(row, values);
          const { sort } = this;
          if (sort) {
            rows = rows.toSorted((left, right) => {
              const [a, b] = [left[sort.column] as string, right[sort.column] as string];
              return (a < b ? -1 : a > b ? 1 : 0) * (sort.ascending ? 1 : -1);
            });
          }
          rows = rows.slice(this.first, this.first + this.max).map((row) => ({ ...row }));
          return rows;
        },
      );
      if (!this.oneRow || !Array.isArray(result.data)) return result;
      const [row = null, ...others] = result.data;
      if (others.length > 0 || (!row && this.oneRow === "required"))
        return { data: null, error: { code: "PGRST116", message: "Expected one row" } };
      return { data: row, error: null };
    });
  }

  private where(test: (row: Row) => boolean): this {
    this.filters.push(test);
    return this;
  }

  select(): this {
    return this;
  }
  insert(values: Row): this {
    this.action = { kind: "insert", values };
    return this;
  }
  update(values: Row): this {
    this.action = { kind: "update", values };
    return this;
  }
  eq(column: string, value: unknown): this {
    return this.where((row) => columnValue(row, column) === value);
  }
  neq(column: string, value: unknown): this {
    return this.where((row) => columnValue(row, column) !== value);
  }
  lt(column: string, value: string): this {
    return this.where((row) => (columnValue(row, column) as string) < value);
  }
  gte(column: string, value: string): this {
    return this.where((row) => (columnValue(row, column) as string) >= value);
  }
  in(column: string, values: readonly unknown[]): this {
    return this.where((row) => values.includes(columnValue(row, column)));
  }
  order(column: string, { ascending = true }: { ascending?: boolean } = {}): this {
    this.sort = { ascending, column };
    return this;
  }
  limit(count: number): this {
    this.max = count;
    return this;
  }
  range(from: number, to: number): this {
    this.first = from;
    return this.limit(to - from + 1);
  }
  maybeSingle(): this {
    this.oneRow = "optional";
    return this;
  }
  single(): this {
    this.oneRow = "required";
    return this;
  }
}

export const INPUT_SHA = "a".repeat(40);
const AGENT_ID = "00000000-0000-4000-8000-000000000001";
const AGENT_PROMPT_ID = "00000000-0000-4000-8000-000000000002";
const workspace = { workspace_id: "ws-1" };
const ACTIVE = ["queued", "started", "running"];

type Agent = (input: AgentRunnerStartInput) => AsyncIterable<AgentEvent>;

/**
 * One claimed job on one stage: the rows `processPipelineJob()` reads, the
 * ownership functions it calls, and the providers behind its mocked modules.
 */
export class PipelineWorld {
  /** Everything the attempt asked the database or a provider for, in order. */
  readonly steps: string[] = [];
  /** Runs before each step of the attempt; throwing fails that step. */
  onStep: (name: string, index: number) => Promise<void> | void = () => undefined;
  /** Runs inside the function that starts the attempt. */
  onStart: () => void = () => undefined;
  agent: Agent = async function* () {
    yield {
      finalOutput: "The deliverable",
      summary: "Done",
      taskComplete: true,
      type: "completion",
    };
  };
  prompt: string | undefined;
  sandboxProvider: "fake" | "vercel" = "vercel";
  installationToken = "installation-token-value";
  /** Whether the database keeps a sandbox that arrived after its run ended. */
  retainsLateSandbox = false;
  stopSandbox: () => Promise<void> = async () => undefined;
  /** The checkout: what the agent committed, and what it only edited. */
  readonly tree = { committed: "", uncommitted: "" };
  readonly createdSandboxes: string[] = [];
  readonly retainedSandboxes: string[] = [];
  readonly stoppedSandboxes: string[] = [];
  readonly failures: Array<{ maxRetries: unknown; message: string; retry: unknown }> = [];
  readonly database: InMemoryDatabase;
  readonly job: Tables<"agent_jobs">;

  constructor(
    options: { stageName?: string; trigger?: Tables<"agent_jobs">["trigger_type"] } = {},
  ) {
    const stage = {
      ...workspace,
      anyone_can_approve: true,
      approver_member_ids: [],
      archived_at: null,
      description: "",
      id: "stage-build",
      name: options.stageName ?? "Build",
      pipeline_id: "pipe-1",
      position: 2,
      prompt_template_md: "Build {{session.title}}",
      slug: "build",
    };
    this.job = {
      ...workspace,
      attempt_count: 1,
      claimed_worker_runtime: null,
      created_at: "2026-12-10T10:00:00.000Z",
      dedupe_key: "pipeline:sess-1:active",
      finished_at: null,
      git_continuity_release_revision: null,
      id: "job-1",
      is_repair: false,
      last_error: null,
      requested_by_member_id: null,
      scheduled_at: null,
      session_id: "sess-1",
      stage_id: stage.id,
      stage_name: stage.name,
      stage_slug: stage.slug,
      started_at: null,
      status: "running",
      trigger_type: options.trigger ?? "manual_run",
      updated_at: "2026-12-10T10:00:00.000Z",
    };
    const promptMd = "Follow the house style.";
    this.database = new InMemoryDatabase(
      {
        agent_jobs: [this.job],
        factory_agent_prompt_revisions: [
          {
            ...workspace,
            agent_id: AGENT_ID,
            factory_id: "factory-1",
            id: AGENT_PROMPT_ID,
            prompt_md: promptMd,
            prompt_sha256: createHash("sha256").update(promptMd).digest("hex"),
          },
        ],
        github_installations: [
          { ...workspace, id: "installation-1", installation_id: 42, suspended: false },
        ],
        github_repositories: [
          {
            ...workspace,
            default_branch: "trunk",
            default_programming_language: null,
            factory_id: "factory-1",
            full_name: "acme/widgets",
            github_installation_id: "installation-1",
            github_installations: { suspended: false, workspace_id: "ws-1" },
            html_url: "https://github.com/acme/widgets",
            id: "repo-1",
            is_archived: false,
            private: true,
          },
        ],
        pipeline_stages: [stage],
        pipelines: [{ ...workspace, id: "pipe-1", operating_rules_md: "Work in small steps." }],
        sessions: [
          {
            ...workspace,
            archived_at: null,
            creator_member_id: "member-1",
            current_artifact_version: 0,
            current_stage_id: stage.id,
            execute_pinned_definition: false,
            execution_purpose: "production",
            factory_definition_revision_id: null,
            factory_id: "factory-1",
            github_repository_id: "repo-1",
            id: "sess-1",
            phase_status: "in_progress",
            pipeline_id: "pipe-1",
            prompt_md: "Add single sign-on",
            rejection_count: 0,
            specification_stage_id: null,
            title: "Sign-on",
          },
        ],
        workspace_agent_config: [
          { ...workspace, key: "agent_provider", value_json: "claude-code" },
          { ...workspace, key: "max_retries", value_json: 1 },
        ],
      },
      this.functions(),
      ({ name }) => this.step(name),
    );
  }

  async step(name: string): Promise<void> {
    this.steps.push(name);
    await this.onStep(name, this.steps.length - 1);
  }

  get session(): Row {
    return this.database.rows("sessions")[0];
  }
  get run(): Row | undefined {
    return this.database.rows("agent_runs")[0];
  }
  get events(): Array<{ kind: string; payload: Row }> {
    return this.database.rows("agent_run_events") as Array<{ kind: string; payload: Row }>;
  }
  get messages(): Array<{ kind: string; message_md: string }> {
    return this.database.rows("agent_run_messages") as Array<{ kind: string; message_md: string }>;
  }
  get artifacts(): unknown[] {
    return this.database.rows("session_artifacts").map((row) => row.artifact_json);
  }
  /** The source a later Retry would start from. */
  get retryCheckpoint(): string | null {
    const [row] = this.database.rows("session_retry_checkpoints");
    return row ? (this.database.storage.get(String(row.path))?.toString() ?? null) : null;
  }

  /** A reviewer or operator ends the run from outside the attempt. */
  cancel(): void {
    if (this.run && ACTIVE.includes(String(this.run.status))) {
      this.run.status = "canceled";
      this.job.status = "canceled";
      this.session.phase_status = "rejected";
    }
  }

  private owns(args: Row): boolean {
    return (
      this.run?.id === args.p_run_id &&
      this.run?.attempt_count === args.p_attempt_count &&
      this.run?.status === "running"
    );
  }

  private functions(): Record<string, (args: Row) => unknown> {
    const fail = (args: Row) => {
      if (this.run?.status === "success") return "success";
      if (!["started", "running"].includes(this.job.status)) return "stale";
      if (this.run && !this.owns(args)) return "stale";
      const retries = args.p_retry === true && this.job.attempt_count < Number(args.p_max_retries);
      this.failures.push({
        maxRetries: args.p_max_retries,
        message: String(args.p_error),
        retry: args.p_retry,
      });
      if (this.run) this.run.status = "error";
      this.job.status = retries ? "queued" : "error";
      this.job.last_error = String(args.p_error);
      this.session.phase_status = "rejected";
      return retries ? "queued" : "error";
    };
    const active = (args: Row) => {
      if (!this.owns(args)) return false;
      if (this.run) this.run.last_activity_at = new Date().toISOString();
      return true;
    };
    let reservations = 0;
    return {
      append_agent_run_event: (args) => {
        if (!active(args)) return false;
        this.database
          .rows("agent_run_events")
          .push({ kind: args.p_kind, payload: args.p_payload, sequence: args.p_sequence });
        return true;
      },
      begin_workspace_resource_operation: () => `operation-${++reservations}`,
      complete_session_job_attempt: () => {
        if (this.run?.status !== "success") return false;
        this.job.status = "success";
        return true;
      },
      fail_session_job_attempt: fail,
      fail_stalled_session_job_attempt: fail,
      get_session_execution_budget: () => [],
      get_session_retry_checkpoint: () => [],
      load_attempt_predecessor_approvals: () => this.database.rows("predecessor_approvals"),
      pin_session_attempt_manifest: (args) => this.owns(args),
      pin_session_job_git_input: (args) =>
        this.owns(args)
          ? [
              {
                base_branch: args.p_base_branch,
                input_ref: null,
                input_sha: args.p_observed_sha,
                repository_full_name: "acme/widgets",
                repository_id: args.p_repository_id,
              },
            ]
          : [],
      record_late_factory_workflow_sandbox: (args) => {
        if (this.retainsLateSandbox) this.retainedSandboxes.push(String(args.p_sandbox_id));
        return this.retainsLateSandbox;
      },
      record_session_attempt_timing: (args) => {
        this.database
          .rows("session_attempt_phase_timings")
          .push({ outcome: args.p_outcome, phase: args.p_phase });
        return this.owns(args);
      },
      record_session_run_usage: (args) => [{ accepted: this.owns(args), exhaustion_code: null }],
      record_workspace_resource_operation: () => true,
      register_factory_workflow_sandbox_acquisition: () => true,
      save_session_retry_checkpoint: (args) => this.saveCheckpoint(args, false),
      save_session_retry_handoff_checkpoint: (args) =>
        this.database
          .rows("session_attempt_phase_timings")
          .some((row) => row.phase === "agent" && row.outcome === "timeout") &&
        this.saveCheckpoint(args, true),
      settle_workspace_resource_operation: () => null,
      start_session_job_attempt: (args) => {
        this.database.rows("agent_runs").push({
          ...workspace,
          agent_id: AGENT_ID,
          agent_job_id: this.job.id,
          agent_prompt_revision_id: AGENT_PROMPT_ID,
          attempt_count: args.p_attempt_count,
          id: "run-1",
          last_activity_at: new Date().toISOString(),
          sandbox_id: null,
          session_id: "sess-1",
          status: "running",
        });
        this.session.phase_status = "in_progress";
        this.onStart();
        return "run-1";
      },
      touch_agent_run_activity: active,
    };
  }

  /** The first committed backup stays until one handoff snapshot replaces it. */
  private saveCheckpoint(args: Row, handoff: boolean): boolean {
    const rows = this.database.rows("session_retry_checkpoints");
    if (!this.owns(args) || (rows[0] && (!handoff || rows[0].handoff))) return false;
    rows[0] = { handoff, path: args.p_checkpoint_path };
    return true;
  }

  // --- Providers behind the mocked modules ---

  createRunner(): AgentRunner {
    return {
      provider: "claude-code",
      start: (input) => {
        this.prompt = input.prompt;
        return this.agent(input);
      },
    };
  }

  async createSandbox(input: {
    onSandboxCreated?: (metadata: {
      provider: "fake" | "vercel";
      sandboxId: string;
    }) => Promise<void>;
  }): Promise<SandboxHandle> {
    await this.step("create sandbox");
    const sandboxId = `sandbox-${this.createdSandboxes.length + 1}`;
    this.createdSandboxes.push(sandboxId);
    await input.onSandboxCreated?.({ provider: this.sandboxProvider, sandboxId });
    return {
      exec: async () => ({
        exitCode: Promise.resolve(0),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => ({ stderr: "", stdout: "" }),
      }),
      id: sandboxId,
      readFile: async () => null,
      repoPath: "/vercel/sandbox",
      stop: async () => {
        await this.stopSandbox();
        this.stoppedSandboxes.push(sandboxId);
      },
      writeFile: async () => undefined,
    };
  }

  async readHead(): Promise<string> {
    await this.step("read source base");
    const { committed } = this.tree;
    return committed ? createHash("sha1").update(committed).digest("hex") : INPUT_SHA;
  }

  async captureSource(scope: "committed" | "working tree"): Promise<SourceCheckpoint> {
    await this.step(`capture ${scope}`);
    const { committed } = this.tree;
    const uncommitted = scope === "working tree" ? this.tree.uncommitted : "";
    if (!committed && !uncommitted) {
      return { baseSha: INPUT_SHA, headSha: INPUT_SHA, kind: "unchanged" };
    }
    const bytes = Buffer.from(JSON.stringify({ committed, uncommitted }));
    return {
      baseSha: INPUT_SHA,
      bytes,
      headSha: createHash("sha1").update(bytes).digest("hex"),
      kind: "bundle",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }

  async stopSandboxById(sandboxId: string): Promise<void> {
    await this.step("stop sandbox by id");
    this.stoppedSandboxes.push(sandboxId);
  }

  async prepareDelivery(input: { onDurable?: () => void }): Promise<boolean> {
    await this.step("prepare delivery");
    input.onDurable?.();
    return this.run?.status === "running";
  }

  async publish(input: { artifactMarkdown: string }): Promise<"adopted" | "stale"> {
    await this.step("publish");
    if (this.run?.status !== "running") return "stale";
    this.database.rows("session_artifacts").push({ artifact_json: input.artifactMarkdown });
    this.run.status = "success";
    this.session.phase_status = "awaiting_review";
    return "adopted";
  }
}
