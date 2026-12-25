import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LINEAR_STATUS_MAPPINGS } from "@/lib/linear-routing/contracts";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { Constants } from "@/lib/supabase/database.types";

const CURRENT_KEY = "ab".repeat(32);
const ROTATED_KEY = "cd".repeat(32);
const STAMP = "2026-10-02T00:00:00Z";

vi.mock("@/lib/linear-routing/server", async (original) => ({
  ...(await original<typeof import("@/lib/linear-routing/server")>()),
  loadLinearRoutingSnapshot: async () => ({
    factories: new Map(),
    statusMappings: DEFAULT_LINEAR_STATUS_MAPPINGS,
    updatedAt: STAMP,
  }),
}));
vi.mock("@/lib/pipeline/cancel", () => ({ cleanupSessionWorkReceipt: async () => {} }));
vi.mock("@/lib/wallie/service", () => ({
  resolveQueuedRunConfig: async () => ({
    modelName: "model",
    modelProvider: "codex",
    runType: "project",
  }),
}));

import { reconcileLinearState } from "./reconciler";

type Row = Record<string, unknown>;
type Session = {
  id: string;
  workspace: number;
  phase: string;
  archived: boolean;
  createdAt: string;
  /** What Linear knows about the linked issue; null once it was deleted there. */
  status: string | null;
  linked: boolean;
};
type World = {
  sessions: Session[];
  /** By workspace: what its saved credential is, and how Linear answers it. */
  credentials?: ("valid" | "undecryptable" | "none")[];
  linear?: ("answers" | "throttles" | "fails")[];
  secretsReadable?: boolean;
};

const workspaceId = (index: number) => `workspace-${index}`;
const issueKey = (session: Session) => `ISSUE-${session.id}`;

/** Runs one real sweep against filter-honouring tables and a fake Linear, and records effects. */
async function sweep(world: World) {
  const transitions: string[] = [];
  const automationPages: { workspace: string; observed: number }[] = [];
  const linearRequests: string[] = [];
  const requestedIssues = new Set<string>();
  const errors: string[] = [];
  const workspaces = [...new Set(world.sessions.map((session) => session.workspace))];
  const credential = (index: number) => world.credentials?.[index] ?? "valid";
  const tables: Record<string, Row[]> = {
    sessions: world.sessions.map((session) => ({
      id: session.id,
      workspace_id: workspaceId(session.workspace),
      factory_id: "factory-1",
      linear_issue_id: session.linked ? issueKey(session) : "",
      phase_status: session.phase,
      archived_at: session.archived ? STAMP : null,
      created_at: session.createdAt,
      updated_at: STAMP,
      execution_exhausted_at: null,
    })),
    workspace_secrets: workspaces
      .filter((index) => credential(index) !== "none")
      .map((index) => ({
        workspace_id: workspaceId(index),
        key: "LINEAR_API_KEY",
        encrypted_value: encryptSecretValue(workspaceId(index), {
          WALLIE_ENCRYPTION_KEY: credential(index) === "valid" ? CURRENT_KEY : ROTATED_KEY,
        }),
      })),
  };
  const compare = (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : a === b ? 0 : 1);

  const admin = {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      const orders: string[] = [];
      let limit = Infinity;
      const where = (matches: (row: Row) => boolean) => (filters.push(matches), query);
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => where((row) => row[key] === value),
        neq: (key: string, value: unknown) => where((row) => row[key] !== value),
        is: (key: string, value: null) => where((row) => row[key] === value),
        gt: (key: string, value: unknown) => where((row) => compare(row[key], value) > 0),
        in: (key: string, values: unknown[]) => where((row) => values.includes(row[key])),
        order: (key: string) => (orders.push(key), query),
        limit: (count: number) => ((limit = count), query),
        then: (resolve: (value: unknown) => unknown) => {
          if (table === "workspace_secrets" && world.secretsReadable === false) {
            return Promise.resolve({ data: null, error: { message: "timeout" } }).then(resolve);
          }
          const rows = tables[table]!.filter((row) => filters.every((matches) => matches(row)));
          rows.sort(
            (a, b) => orders.map((key) => compare(a[key], b[key])).find((order) => order) ?? 0,
          );
          return Promise.resolve({ data: rows.slice(0, limit), error: null }).then(resolve);
        },
      };
      return query;
    },
    async rpc(name: string, args: Row) {
      if (name === "read_linear_automation_span_cursor") {
        return { data: [{ after_session_id: null, generation: 0 }], error: null };
      }
      if (name === "commit_linear_automation_span_page") {
        automationPages.push({
          workspace: String(args.p_workspace_id),
          observed: (args.p_observations as unknown[]).length,
        });
        return { data: [{ after_session_id: null, generation: 1 }], error: null };
      }
      if (name !== "apply_observed_linear_session_transition") throw new Error(name);
      transitions.push((args.p_observation as { sessionId: string }).sessionId);
      return { data: [{ outcome: "routed", job_ids: [], run_ids: [] }], error: null };
    },
  };

  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>).Authorization!;
    linearRequests.push(key);
    const { variables } = JSON.parse(String(init.body)) as { variables: Record<string, string> };
    for (const id of Object.values(variables)) requestedIssues.add(id);
    const behaviour = world.linear?.[workspaces.find((index) => workspaceId(index) === key)!];
    if (behaviour === "throttles") return new Response("", { status: 429 });
    if (behaviour === "fails") return Response.json({ errors: [{ message: "unavailable" }] });
    const data = Object.fromEntries(
      Object.entries(variables).map(([name, id]) => {
        const session = world.sessions.find((item) => issueKey(item) === id);
        return [
          name.replace("id", "issue"),
          session && session.status !== null
            ? {
                id: "66310000-0000-4000-8000-000000000001",
                updatedAt: STAMP,
                state: { id: "state", name: session.status },
                team: null,
                project: null,
                stateHistory: {
                  nodes: [{ id: "span", stateId: "state", startedAt: STAMP, endedAt: null }],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              }
            : null,
        ];
      }),
    );
    return Response.json({ data });
  });
  vi.spyOn(console, "error").mockImplementation((message: string, detail: unknown) => {
    errors.push(`${message} ${JSON.stringify(detail)}`);
  });

  const result = await reconcileLinearState(admin as never);
  return {
    automationPages,
    errors,
    linearRequests,
    requestedIssues: [...requestedIssues].sort(),
    result,
    transitions: transitions.sort(),
  };
}

const phases = Constants.public.Enums.pipeline_phase_status;
const statuses = Object.values(DEFAULT_LINEAR_STATUS_MAPPINGS).flat();

function sessions(options: {
  workspaces: number;
  size: { minLength: number; maxLength: number };
  vary?: boolean;
  deleted?: boolean;
}) {
  return fc
    .array(
      fc.record({
        workspace: fc.nat(options.workspaces - 1),
        phase: fc.constantFrom(...phases),
        archived: options.vary
          ? fc.oneof({ weight: 5, arbitrary: fc.constant(false) }, fc.constant(true))
          : fc.constant(false),
        linked: options.vary
          ? fc.oneof({ weight: 9, arbitrary: fc.constant(true) }, fc.constant(false))
          : fc.constant(true),
        // Bulk imports create many sessions in the same instant.
        createdAt: fc.constantFrom(STAMP, "2026-10-02T00:00:01Z", "2026-10-02T00:00:02Z"),
        status: options.deleted
          ? fc.option(fc.constantFrom(...statuses), { nil: null, freq: 3 })
          : fc.constantFrom(...statuses, "A status nobody mapped"),
      }),
      options.size,
    )
    .map((rows) =>
      rows.map((row, index): Session => {
        // Ids are not in creation order, as with random uuids.
        const scattered = (index * 7_919) % 10_007;
        return { ...row, id: `session-${String(scattered).padStart(5, "0")}` };
      }),
    );
}

const ids = (list: Session[]) => list.map((session) => session.id).sort();

describe("Linear reconciliation sweep invariants", () => {
  beforeEach(() => {
    vi.stubEnv("WALLIE_ENCRYPTION_KEY", CURRENT_KEY);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Fix: 23a31f13 (#57)
  it("a sweep routes a linked session whatever its phase", async () => {
    await fc.assert(
      fc.asyncProperty(
        sessions({ workspaces: 3, size: { minLength: 1, maxLength: 6 } }),
        async (drafts) => {
          const all = drafts.flatMap((draft) =>
            phases.map((phase) => ({ ...draft, phase, id: `${draft.id}-${phase}` })),
          );
          expect((await sweep({ sessions: all })).transitions).toEqual(ids(all));
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: e2cec773 (#101)
  it("a sweep never asks Linear about, or routes, an archived session", async () => {
    await fc.assert(
      fc.asyncProperty(
        sessions({ workspaces: 3, size: { minLength: 1, maxLength: 20 }, vary: true }),
        fc.nat(19),
        async (drafts, archivedIndex) => {
          const all = drafts.map((session, index) =>
            index === archivedIndex % drafts.length
              ? { ...session, archived: true, linked: true }
              : session,
          );
          const { requestedIssues, transitions } = await sweep({ sessions: all });
          const live = all.filter((session) => session.linked && !session.archived);
          expect(transitions).toEqual(ids(live));
          expect(requestedIssues).toEqual(live.map(issueKey).sort());
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: 4056c414 (#543)
  it("a sweep of many pages routes every linked session once, even when many share a creation time", async () => {
    await fc.assert(
      fc.asyncProperty(
        sessions({ workspaces: 3, size: { minLength: 0, maxLength: 170 }, vary: true }),
        sessions({ workspaces: 3, size: { minLength: 51, maxLength: 60 } }),
        async (varied, extra) => {
          const all = [
            ...varied,
            ...extra.map((session) => ({ ...session, id: `${session.id}-extra` })),
          ];
          const live = all.filter((session) => session.linked && !session.archived);
          expect((await sweep({ sessions: all })).transitions).toEqual(ids(live));
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: 8cf0e217 (#41)
  it("a sweep asks Linear at most once per workspace on each page of sessions, plus once for its automation page", async () => {
    await fc.assert(
      fc.asyncProperty(
        sessions({ workspaces: 3, size: { minLength: 12, maxLength: 170 }, vary: true }),
        async (all) => {
          const live = all
            .filter((session) => session.linked && !session.archived)
            .sort((a, b) => (a.id < b.id ? -1 : 1));
          const { linearRequests, requestedIssues } = await sweep({ sessions: all });
          expect(requestedIssues).toEqual(live.map(issueKey).sort());
          for (const index of new Set(live.map((session) => session.workspace))) {
            const pages = new Set(
              live.flatMap((session, position) =>
                session.workspace === index ? [Math.floor(position / 50)] : [],
              ),
            );
            const sent = linearRequests.filter((key) => key === workspaceId(index)).length;
            expect(sent).toBeLessThanOrEqual(pages.size + 1);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: fb40275a (#787), 8cf0e217 (#41)
  it("a workspace Linear is throttling gets one request per sweep and never costs another workspace a transition", async () => {
    await fc.assert(
      fc.asyncProperty(
        sessions({ workspaces: 5, size: { minLength: 60, maxLength: 130 } }),
        fc.array(fc.constantFrom("answers" as const, "throttles" as const), {
          minLength: 4,
          maxLength: 4,
        }),
        fc.nat(4),
        async (all, rest, throttledIndex) => {
          const linear = [...rest];
          linear.splice(throttledIndex, 0, "throttles");
          const { linearRequests, result, transitions } = await sweep({ sessions: all, linear });
          const throttled = all.filter((session) => linear[session.workspace] === "throttles");
          const open = all.filter((session) => linear[session.workspace] === "answers");

          expect(transitions).toEqual(ids(open));
          expect(result.rateLimited).toBe(throttled.length > 0);
          const limitedWorkspaces = new Set(throttled.map((item) => workspaceId(item.workspace)));
          expect(linearRequests.filter((key) => limitedWorkspaces.has(key)).sort()).toEqual(
            [...limitedWorkspaces].sort(),
          );
        },
      ),
      { numRuns: 60 },
    );
  });

  describe("workspace credentials", () => {
    const credentials = fc.array(
      fc.constantFrom("valid" as const, "undecryptable" as const, "none" as const),
      { minLength: 4, maxLength: 4 },
    );

    // Fix: fb40275a (#787)
    it("a credential that cannot be decrypted is reported and holds its workspace, unlike one never saved", async () => {
      await fc.assert(
        fc.asyncProperty(
          sessions({ workspaces: 4, size: { minLength: 1, maxLength: 12 } }),
          credentials,
          async (all, saved) => {
            const world = await sweep({ sessions: all, credentials: saved });
            const present = [...new Set(all.map((session) => session.workspace))].sort();
            const having = (state: (typeof saved)[number]) =>
              present.filter((index) => saved[index] === state);
            const broken = having("undecryptable");

            expect(world.transitions).toEqual(
              ids(all.filter((session) => saved[session.workspace] === "valid")),
            );
            expect(world.result.incomplete ?? false).toBe(broken.length > 0);
            expect(world.result.skipped ?? false).toBe(having("none").length > 0);
            expect(world.errors.sort()).toEqual(
              broken.map(
                (index) =>
                  `[reconciler] failed to decrypt Linear API key ${JSON.stringify({ workspaceId: workspaceId(index) })}`,
              ),
            );
            expect(world.automationPages.map((page) => page.workspace).sort()).toEqual(
              present.filter((index) => saved[index] !== "undecryptable").map(workspaceId),
            );
          },
        ),
        { numRuns: 150 },
      );
    });

    // Fix: fb40275a (#787)
    it("credentials that cannot be read hold every workspace instead of passing for never saved", async () => {
      await fc.assert(
        fc.asyncProperty(
          sessions({ workspaces: 4, size: { minLength: 1, maxLength: 12 } }),
          credentials,
          async (all, saved) => {
            const world = await sweep({
              sessions: all,
              credentials: saved,
              secretsReadable: false,
            });
            expect(world.result).toEqual({
              checked: 0,
              canceled: 0,
              rateLimited: false,
              incomplete: true,
            });
            expect(world.transitions).toEqual([]);
            expect(world.automationPages).toEqual([]);
            expect(new Set(world.errors)).toEqual(
              new Set(['[reconciler] failed to load Linear API keys {"error":"timeout"}']),
            );
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  // Fix: 68c67523 (#814)
  it("a sweep counts exactly the sessions Linear answered for, and says whether the rest were unread, throttled or without a key", async () => {
    await fc.assert(
      fc.asyncProperty(
        sessions({ workspaces: 3, size: { minLength: 1, maxLength: 12 }, deleted: true }),
        fc.array(
          fc.oneof(
            { weight: 3, arbitrary: fc.constant("answers" as const) },
            {
              weight: 2,
              arbitrary: fc.constantFrom(
                "fails" as const,
                "throttles" as const,
                "none" as const,
                "undecryptable" as const,
              ),
            },
          ),
          { minLength: 3, maxLength: 3 },
        ),
        async (all, workspaces) => {
          const { result } = await sweep({
            sessions: all,
            credentials: workspaces.map((state) =>
              state === "none" || state === "undecryptable" ? state : "valid",
            ),
            linear: workspaces.map((state) =>
              state === "fails" || state === "throttles" ? state : "answers",
            ),
          });
          const outcomes = all.map((session) => {
            const state = workspaces[session.workspace]!;
            if (state === "throttles" || state === "none") return state;
            return state === "answers" && session.status !== null ? "read" : "unread";
          });
          expect(result).toEqual({
            checked: outcomes.filter((outcome) => outcome === "read").length,
            canceled: 0,
            rateLimited: outcomes.includes("throttles"),
            ...(outcomes.includes("unread") ? { incomplete: true } : {}),
            ...(outcomes.includes("none") ? { skipped: true } : {}),
          });
        },
      ),
      { numRuns: 150 },
    );
  });
});
