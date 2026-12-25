import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadWorkspaceAgentConfig } from "@/lib/agent-runner";
import {
  AGENT_PROVIDERS,
  RECOMMENDED_AGENT_MODELS,
  UNSET_AGENT_PROVIDER_FALLBACK,
  type AgentProvider,
} from "@/lib/agent-config/contracts";
import type { Enums } from "@/lib/supabase/database.types";
import { cancelWallieRun, enqueueSessionJobWithRun } from "@/lib/wallie/service";

vi.mock("@/lib/worker/wake", () => ({ wakeWorker: vi.fn(async () => undefined) }));

type Admin = Parameters<typeof enqueueSessionJobWithRun>[0]["admin"];
type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;

/** An admin client whose tables answer from `read` and whose RPCs answer from `rpc`. */
function fakeAdmin(read: (table: string, filters: Map<string, unknown>) => unknown, rpc: Rpc) {
  const from = (table: string) => {
    const filters = new Map<string, unknown>();
    const answer = async () => ({ data: read(table, filters), error: null });
    const query: Record<string, unknown> = {
      select: () => query,
      eq: (column: string, value: unknown) => (filters.set(column, value), query),
      in: (column: string, value: unknown) => (filters.set(column, value), query),
      insert: async () => ({ data: null, error: null }),
      maybeSingle: answer,
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        answer().then(resolve, reject),
    };
    return query;
  };
  return { from, rpc } as unknown as Admin;
}

const session = { id: "session", workspace_id: "workspace", current_stage_id: "stage" };
const unpinnedSession = {
  ...session,
  execute_pinned_definition: false,
  factory_definition_revision_id: null,
  factory_id: "factory",
};

const savedProvider: fc.Arbitrary<{ saved?: string; canonical: AgentProvider }> = fc.oneof(
  fc.constant({ canonical: UNSET_AGENT_PROVIDER_FALLBACK }),
  fc.constant({ saved: "claude_code", canonical: "claude-code" as const }),
  fc.constantFrom(...AGENT_PROVIDERS).map((provider) => ({ saved: provider, canonical: provider })),
);
const modelName = fc.stringMatching(/^[a-z][a-z0-9./-]{0,30}$/);
const triggerType = fc.constantFrom("manual_retry", "assignment") as fc.Arbitrary<
  Parameters<typeof enqueueSessionJobWithRun>[0]["triggerType"]
>;

describe("queued run invariants", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  // Fix: 44be8cf9 (#47)
  it("queues every unpinned run and retry with the provider and model its workspace configured for the runner", async () => {
    await fc.assert(
      fc.asyncProperty(
        savedProvider,
        fc.option(modelName, { nil: undefined }),
        fc.option(fc.uuid(), { nil: undefined }),
        triggerType,
        async (provider, model, retryRunId, trigger) => {
          const calls: Array<Record<string, unknown>> = [];
          const rows = [
            ...(provider.saved ? [{ key: "agent_provider", value_json: provider.saved }] : []),
            ...(model ? [{ key: "agent_model", value_json: model }] : []),
          ];
          const admin = fakeAdmin(
            (table, filters) =>
              table === "workspace_agent_config" && filters.get("workspace_id") === "workspace"
                ? rows
                : table === "sessions"
                  ? unpinnedSession
                  : null,
            async (_name, args) => {
              calls.push(args);
              return { data: [{ created: true, job_id: "job", run_id: null }], error: null };
            },
          );
          await enqueueSessionJobWithRun({
            admin,
            requestedByMemberId: "member",
            runType: "code",
            session,
            triggerType: trigger,
            ...(retryRunId ? { retryRunId } : {}),
          } as Parameters<typeof enqueueSessionJobWithRun>[0]);

          expect(
            calls.map((args) => [args.p_agent_model_provider, args.p_agent_model_name]),
          ).toEqual([[provider.canonical, model ?? RECOMMENDED_AGENT_MODELS[provider.canonical]]]);
          const started = await loadWorkspaceAgentConfig(admin, "workspace");
          expect(calls[0]).toMatchObject({
            p_agent_model_provider: started.provider,
            p_agent_model_name: started.model,
          });
        },
      ),
    );
  });

  // Fix: f2da2c0e (#908)
  it("surfaces every checkpoint RPC error of an unpinned retry without calling another enqueue RPC", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          code: fc.oneof(
            { weight: 2, arbitrary: fc.constant("PGRST202") },
            { weight: 1, arbitrary: fc.constantFrom("", "55000", "42501", "PGRST203", "57014") },
            { weight: 1, arbitrary: fc.string({ maxLength: 8 }) },
          ),
          details: fc.string(),
          hint: fc.string(),
          message: fc.string(),
        }),
        fc.uuid(),
        savedProvider,
        async (error, retryRunId, provider) => {
          const called: Array<[string, unknown]> = [];
          const admin = fakeAdmin(
            (table) =>
              table === "sessions"
                ? unpinnedSession
                : table === "workspace_agent_config" && provider.saved
                  ? [{ key: "agent_provider", value_json: provider.saved }]
                  : [],
            async (name, args) => {
              called.push([name, args.p_retry_run_id]);
              return name === "enqueue_session_retry_with_checkpoint"
                ? { data: null, error }
                : { data: [{ created: true, job_id: "job", run_id: null }], error: null };
            },
          );
          const outcome = await enqueueSessionJobWithRun({
            admin,
            requestedByMemberId: "member",
            retryRunId,
            runType: "code",
            session,
            triggerType: "manual_retry",
          }).then(
            () => "enqueued",
            (reason: unknown) => reason,
          );
          expect(called).toEqual([["enqueue_session_retry_with_checkpoint", retryRunId]]);
          expect(outcome).toBe(error);
        },
      ),
    );
  });
});

type RunStatus = Enums<"agent_run_status">;
const ACTIVE = ["queued", "started", "running"] as const satisfies readonly RunStatus[];
const TERMINAL = ["success", "error", "canceled"] as const satisfies readonly RunStatus[];

describe("cancelWallieRun invariants", () => {
  // Fix: c4f1053b (#541)
  it("cancels a session's active run only when the request names it, and says canceled exactly then", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Older attempts are terminal; the newest may be active, as the queue allows one.
        fc.array(fc.constantFrom(...TERMINAL), { maxLength: 3 }),
        fc.constantFrom<RunStatus>(...ACTIVE, ...TERMINAL),
        // What the queue does after the request read its run, before the cancel commits.
        fc.constantFrom("nothing", "finish", "finish-and-start-newer"),
        fc.constantFrom(...ACTIVE),
        fc.nat(),
        async (older, newest, meanwhile, newerStatus, pick) => {
          const runs = [...older, newest].map((status, index) => ({
            id: `run-${index}`,
            session_id: "session",
            workspace_id: "workspace",
            sandbox_id: null,
            status: status as RunStatus,
          }));
          const isActive = (run: { status: RunStatus }) =>
            (ACTIVE as readonly RunStatus[]).includes(run.status);
          // Bias to the newest run: it is the one a page offers to cancel.
          const requested = pick % 2 ? runs.at(-1)! : runs[pick % runs.length]!;
          let reads = 0;
          let atCommit = new Map<string, RunStatus>();
          const admin = fakeAdmin(
            (table, filters) => {
              if (table !== "agent_runs") return null;
              const ids = [filters.get("id")].flat();
              const found = runs.filter((run) => ids.includes(run.id)).map((run) => ({ ...run }));
              if (reads++ === 0 && meanwhile !== "nothing") {
                for (const run of runs.filter(isActive)) run.status = "success";
                if (meanwhile === "finish-and-start-newer")
                  runs.push({ ...runs[0]!, id: "run-newer", status: newerStatus });
              }
              return Array.isArray(filters.get("id")) ? found : (found[0] ?? null);
            },
            // The contract of cancel_session_job_attempts: with an expected run, only while it is active.
            async (_name, args) => {
              atCommit = new Map(runs.map((run) => [run.id, run.status]));
              const expected = args.p_expected_run_id;
              const active = runs.filter(isActive);
              const canceled =
                expected === undefined || active.some((run) => run.id === expected) ? active : [];
              for (const run of canceled) run.status = "canceled";
              return {
                data: [{ job_ids: [], run_ids: canceled.map((run) => run.id) }],
                error: null,
              };
            },
          );

          const result = await cancelWallieRun({
            admin,
            requestedByMemberId: "member",
            runId: requested.id,
            workspace: { id: "workspace", name: "Acme", slug: "acme" },
          });

          const canceledNow = runs
            .filter((run) => run.status === "canceled" && atCommit.has(run.id))
            .filter((run) => atCommit.get(run.id) !== "canceled")
            .map((run) => run.id);
          expect(canceledNow.filter((id) => id !== requested.id)).toEqual([]);
          expect(result.canceled).toBe(canceledNow.includes(requested.id));
          expect(result.run.id).toBe(requested.id);
        },
      ),
      { numRuns: 200 },
    );
  });
});
