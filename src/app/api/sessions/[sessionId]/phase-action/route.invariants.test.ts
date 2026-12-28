import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  resolveQueuedRunConfig: vi.fn(),
}));

// The real approval and follow-up commands run; only the database, configuration and worker are faked.
vi.mock("@/lib/pipeline/pr-readiness", () => ({
  evaluateSessionPrReadiness: async () => null,
}));
vi.mock("@/lib/wallie/service", () => ({
  resolveQueuedRunConfig: mocked.resolveQueuedRunConfig,
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: async () => undefined }));
vi.mock("@/lib/rate-limit", () => ({
  enforceRateLimit: async () => ({ response: null, result: {} }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { POST } from "./route";

type Row = Record<string, unknown>;
type DbError = { code?: string; details?: string; message: string };
type RpcCall = { args: Row; name: string };

const LIVE_ARTIFACT = "a0000000-0000-4000-8000-000000000001";
const LIVE_STAGE = "b0000000-0000-4000-8000-000000000001";
const PHASES = ["in_progress", "awaiting_review", "approved", "rejected"] as const;
const ACTIONS = ["approve", "reject"] as const;

const session = (over: Row = {}): Row => ({
  archived_at: null,
  current_artifact_id: LIVE_ARTIFACT,
  current_artifact_version: 3,
  current_stage_id: LIVE_STAGE,
  currentStage: { description: "", id: LIVE_STAGE, name: "Plan", position: 1, slug: "plan" },
  execute_pinned_definition: false,
  factory_definition_revision_id: null,
  factory_id: "factory-1",
  id: "51000000-0000-4000-8000-000000000001",
  phase_status: "awaiting_review",
  rejection_count: 0,
  updated_at: "2026-12-01T00:00:00.000Z",
  workspace_id: "ws-1",
  ...over,
});
const member = (over: Row = {}): Row => ({
  id: "member-1",
  is_active: true,
  kind: "human",
  role: "owner",
  user_id: "user-1",
  workspace_id: "ws-1",
  ...over,
});
const body = (over: Row = {}): Row => ({
  action: "approve",
  artifactId: LIVE_ARTIFACT,
  expectedReviewRevision: 7,
  stageId: LIVE_STAGE,
  version: 3,
  ...over,
});
const reviewBody = (action: (typeof ACTIONS)[number], over: Row = {}) =>
  body({ action, ...(action === "reject" ? { feedbackText: "Sharpen the scope." } : {}), ...over });

const sentThreads = (over: Row): Row => ({
  expectedReviewRevision: 7,
  requestId: "e1b2c3d4-0001-4000-8000-000000000001",
  selectedThreadIds: ["f1b2c3d4-0001-4000-8000-000000000001"],
  ...over,
});

/** One table read. Every filter narrows the rows, as PostgREST does. */
function query(rows: Row[], error: DbError | null) {
  let found = rows;
  const read = async (required: boolean) => {
    if (error) return { data: null, error };
    if (found.length > 1 || (required && !found.length))
      return { data: null, error: { code: "PGRST116", message: "row count" } };
    return { data: found[0] ?? null, error: null };
  };
  const chain = {
    eq(column: string, value: unknown) {
      found = found.filter((row) => row[column] === value);
      return chain;
    },
    maybeSingle: () => read(false),
    select: () => chain,
    single: () => read(true),
  };
  return chain;
}

/** Sends one request to a database in the given state and reports what came back and was run. */
async function post(
  text: string,
  db: {
    feedbackBatch?: boolean;
    members?: Row[];
    /** The table whose read before the decision fails, and how. */
    readError?: { error: DbError; table: string };
    rereadError?: DbError;
    rpcError?: DbError;
    rpcRefuses?: boolean;
    session?: Row;
  } = {},
) {
  const calls: RpcCall[] = [];
  const from = (table: string) => {
    if (table === db.readError?.table && !calls.length) return query([], db.readError.error);
    if (table === "workspace_members") return query(db.members ?? [member()], null);
    if (table === "sessions")
      return query([db.session ?? session()], calls.length ? (db.rereadError ?? null) : null);
    if (table === "pipeline_stages")
      return query(
        [{ anyone_can_approve: true, id: LIVE_STAGE, name: "Plan", workspace_id: "ws-1" }],
        null,
      );
    return query([], null);
  };
  mocked.createSupabaseServerClient.mockResolvedValue({ from });
  mocked.createSupabaseAdminClient.mockReturnValue({
    from,
    rpc: async (name: string, args: Row) => {
      calls.push({ args, name });
      if (db.rpcError) return { data: null, error: db.rpcError };
      const row = {
        ...session({ phase_status: "in_progress" }),
        job_id: "job-1",
        run_id: "run-1",
        ...(db.feedbackBatch ? { feedback_batch_id: "batch-1" } : {}),
      };
      return { data: db.rpcRefuses ? [] : [row], error: null };
    },
  });
  const request = new Request("http://localhost/api/sessions/session-1/phase-action", {
    body: text,
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  try {
    const response = await POST(request, {
      params: Promise.resolve({ sessionId: "51000000-0000-4000-8000-000000000001" }),
    });
    return { calls, json: await response.text(), status: response.status as number | string };
  } catch (error) {
    return { calls, json: "", status: `threw ${error instanceof Error ? error.message : error}` };
  }
}

const codeOf = (json: string) => (JSON.parse(json || "{}") as { code?: string }).code;

const FIELDS = [
  ...["action", "artifactId", "expectedReviewRevision", "feedbackSubmission", "feedbackText"],
  ...["stageId", "version"],
];
const isRecord = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const uuid = (id: unknown) =>
  typeof id === "string" && /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
const count = (number: unknown, max: number) =>
  typeof number === "number" && Number.isInteger(number) && number >= 0 && number <= max;

/** A keyed feedback submission: a request id, the review revision, and up to 20 distinct threads. */
function matchesSubmission(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.keys(value).sort().join() === "expectedReviewRevision,requestId,selectedThreadIds" &&
    uuid(value.requestId) &&
    count(value.expectedReviewRevision, Number.MAX_SAFE_INTEGER) &&
    Array.isArray(value.selectedThreadIds) &&
    value.selectedThreadIds.length <= 20 &&
    value.selectedThreadIds.every(uuid) &&
    new Set(value.selectedThreadIds).size === value.selectedThreadIds.length
  );
}

// Written from the documented contract, not from the route's schema.
function matchesContract(input: unknown): input is Row {
  return (
    isRecord(input) &&
    Object.keys(input).every((key) => FIELDS.includes(key)) &&
    (input.action === "approve" || input.action === "reject") &&
    uuid(input.artifactId) &&
    uuid(input.stageId) &&
    count(input.version, 2 ** 31 - 1) &&
    (input.expectedReviewRevision === undefined
      ? input.action === "reject"
      : count(input.expectedReviewRevision, Number.MAX_SAFE_INTEGER)) &&
    (input.feedbackText === undefined ||
      (typeof input.feedbackText === "string" && [...input.feedbackText].length <= 4000)) &&
    (input.feedbackSubmission === undefined ||
      (input.action === "reject" && matchesSubmission(input.feedbackSubmission)))
  );
}

type Failure = { code: string; kind: "error" } | { kind: "no row" } | { kind: "preparation" };

/** Fails the command in the given way and checks its status and code, and that no detail leaks. */
async function expectOwnAnswer(
  sent: Row,
  answers: Record<string, [number, string]>,
  failure: Failure,
  detail: string,
) {
  const message = `backend detail ${detail}`;
  if (failure.kind === "preparation")
    mocked.resolveQueuedRunConfig.mockRejectedValueOnce(new Error(message));
  const { json, status } = await post(JSON.stringify(sent), {
    rpcRefuses: failure.kind === "no row",
    ...(failure.kind === "error" ? { rpcError: { code: failure.code, message } } : {}),
  });
  const [expectedStatus, expectedCode] =
    failure.kind === "preparation"
      ? [422, "mutation_failed"]
      : failure.kind === "no row"
        ? [409, "stale_version"]
        : (answers[failure.code] ?? [500, "mutation_failed"]);
  expect({ code: codeOf(json), failure, leaked: json.includes(message), status }).toEqual({
    code: expectedCode,
    failure,
    leaked: false,
    status: expectedStatus,
  });
}

describe("POST /api/sessions/[sessionId]/phase-action", () => {
  beforeEach(() => {
    mocked.resolveQueuedRunConfig.mockReset().mockResolvedValue({
      modelName: "gpt-5.5",
      modelProvider: "codex",
      runType: "project",
    });
  });

  // Fix: 18b6bb55 (#1174)
  it("acts only as the caller's own active human membership in the session's workspace", async () => {
    const places = ["ws-1", "ws-2"].flatMap((workspace_id) =>
      ["user-1", "user-2"].map((user_id) => ({ user_id, workspace_id })),
    );
    // Each person has no membership of a workspace, or one that is active or not, human or not.
    const states = [null, [true, "human"], [false, "human"], [true, "wallie"]] as const;
    for (let table = 0; table < states.length ** places.length; table += 1) {
      const members = places.flatMap((place, index) => {
        const state = states[Math.floor(table / states.length ** index) % states.length];
        if (!state) return [];
        const id = `${place.user_id} of ${place.workspace_id}`;
        return [member({ ...place, id, is_active: state[0], kind: state[1] })];
      });
      const own = members.some(
        ({ id, is_active, kind }) => id === "user-1 of ws-1" && is_active && kind === "human",
      );
      for (const action of ACTIONS) {
        const { calls, json, status } = await post(JSON.stringify(reviewBody(action)), { members });
        const actors = calls.map(({ args }) =>
          action === "approve" ? args.approver_member_id : args.p_requested_by_member_id,
        );
        expect({ action, actors, code: codeOf(json), members, status }).toEqual({
          action,
          actors: own ? ["user-1 of ws-1"] : [],
          code: own ? undefined : "forbidden",
          members,
          status: own ? 200 : 403,
        });
      }
    }
  });

  // Fix: 19c463d6 (#200)
  it("refuses an approval or a plain rejection of an archived session in every phase, before any write", async () => {
    for (const phase_status of PHASES) {
      for (const action of ACTIONS) {
        const text = JSON.stringify(reviewBody(action));
        const archived = await post(text, {
          session: session({ archived_at: "2026-12-01T00:00:00.000Z", phase_status }),
        });
        expect({
          action,
          code: codeOf(archived.json),
          phase_status,
          status: archived.status,
          writes: archived.calls.map(({ name }) => name),
        }).toEqual({
          action,
          // Final approval also sets the archive time, so a finished session is not called archived.
          code: phase_status === "approved" ? "invalid_state" : "archived",
          phase_status,
          status: 409,
          writes: [],
        });
        const open = await post(text, { session: session({ phase_status }) });
        expect(open.calls).toHaveLength(phase_status === "awaiting_review" ? 1 : 0);
      }
    }
  });

  // Fix: e4142bac (#405)
  it("answers 400 without running a review command for every body outside the contract", async () => {
    const thread = fc.uuid();
    const submission = fc.record({
      expectedReviewRevision: fc.nat(),
      requestId: fc.uuid(),
      selectedThreadIds: fc.oneof(
        fc.array(thread, { maxLength: 3 }),
        fc.uniqueArray(thread, { maxLength: 21, minLength: 20 }),
        thread.map((id) => [id, id]),
      ),
    });
    const valid = fc.record(
      {
        action: fc.constantFrom(...ACTIONS),
        artifactId: fc.uuid(),
        expectedReviewRevision: fc.nat(),
        feedbackSubmission: submission,
        feedbackText: fc.string(),
        stageId: fc.uuid(),
        version: fc.nat(),
      },
      { requiredKeys: ["action", "artifactId", "expectedReviewRevision", "stageId", "version"] },
    );
    const odd = fc.oneof(
      fc.jsonValue(),
      fc.constantFrom(null, -1, 1.5, 2 ** 31, "", "3", "x".repeat(4001), [], {}, "delete"),
    );
    const key = fc.constantFrom(...FIELDS, "extra");
    const spoiled = fc
      .tuple(valid, key, fc.option(odd, { nil: undefined }))
      .map(([input, name, value]): unknown => ({ ...input, [name]: value }));
    const spoiledSubmission = fc
      .tuple(
        valid,
        submission,
        fc.constantFrom("expectedReviewRevision", "requestId", "selectedThreadIds", "extra"),
        fc.option(odd, { nil: undefined }),
      )
      .map(([input, sent, name, value]) => ({
        ...input,
        action: "reject",
        feedbackSubmission: { ...sent, [name]: value },
      }));
    const text = fc.oneof(
      { arbitrary: spoiledSubmission.map((value) => JSON.stringify(value)), weight: 2 },
      { arbitrary: spoiled.map((value) => JSON.stringify(value)), weight: 6 },
      { arbitrary: valid.map((value) => JSON.stringify(value)), weight: 2 },
      { arbitrary: fc.jsonValue().map((value) => JSON.stringify(value)), weight: 2 },
      { arbitrary: fc.constantFrom("", "{", "undefined", "{'action':'approve'}"), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(text, async (sent) => {
        let value: unknown;
        try {
          value = JSON.parse(sent);
        } catch {
          value = undefined;
        }
        const { calls, json, status } = await post(sent);
        // A rejection also has to say something, in a note or in the threads it selects.
        const accepted =
          matchesContract(value) &&
          (value.action === "approve" ||
            String(value.feedbackText ?? "").trim() !== "" ||
            (value.feedbackSubmission as { selectedThreadIds?: unknown[] } | undefined)
              ?.selectedThreadIds?.length);
        expect({ code: codeOf(json), commands: calls.length, status }).toEqual(
          accepted
            ? { code: undefined, commands: 1, status: 200 }
            : { code: "invalid_input", commands: 0, status: 400 },
        );
      }),
      {
        examples: [
          ["null"],
          [JSON.stringify(body({ action: "delete" }))],
          ...[
            { feedbackText: { text: "no" } },
            { feedbackText: "x".repeat(4001) },
            { feedbackSubmission: sentThreads({ selectedThreadIds: ["not-a-uuid"] }) },
            { feedbackSubmission: sentThreads({ expectedReviewRevision: -1 }) },
            { feedbackSubmission: sentThreads({ expectedReviewRevision: 1.5 }) },
          ].map((over): [string] => [JSON.stringify(reviewBody("reject", over))]),
        ],
        numRuns: 400,
      },
    );
  });

  // Fix: 954f1450 (#542)
  it("decides on exactly the stage, artifact and version the reviewer sent, never the live ones", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ACTIONS),
        fc.record({ artifactId: fc.uuid(), stageId: fc.uuid(), version: fc.nat(9) }),
        fc.constantFrom("artifactId", "stageId", "version"),
        async (action, shown, omitted) => {
          const { calls } = await post(JSON.stringify(reviewBody(action, shown)));
          const decided = calls.map(({ args }) =>
            action === "approve"
              ? {
                  artifactId: args.expected_artifact_id,
                  stageId: args.expected_stage_id,
                  version: args.expected_version,
                }
              : {
                  artifactId: args.p_expected_artifact_id,
                  stageId: args.p_expected_stage_id,
                  version: args.p_artifact_version,
                },
          );
          expect(decided).toEqual([shown]);
          const partial = await post(
            JSON.stringify(reviewBody(action, { ...shown, [omitted]: undefined })),
          );
          expect({ omitted, ...partial }).toMatchObject({ calls: [], omitted, status: 400 });
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 602aa53a (#925)
  it("reports a failed approval command as a changed review only for PT412, 40001 or a codeless refusal, and never repeats its error text", async () => {
    const answers: Record<string, [number, string]> = {
      "40001": [409, "stale_version"],
      "42501": [403, "forbidden"],
      PT409: [409, "blocking_review"],
      PT412: [409, "stale_version"],
      PT422: [422, "invalid_state"],
      PT423: [409, "invalid_state"],
      PT428: [409, "pr_readiness"],
    };
    const code = fc.oneof(
      fc.constantFrom(...Object.keys(answers)),
      fc.constantFrom("08006", "57014", "P0001", "PGRST301", "XX000", "23505", "55000"),
      fc.stringMatching(/^[0-9A-Z]{5}$/),
    );
    const refusal = fc.oneof(
      code.map((value): Failure => ({ code: value, kind: "error" })),
      fc.constant<Failure>({ kind: "no row" }),
      fc.constant<Failure>({ kind: "preparation" }),
    );
    await fc.assert(
      fc.asyncProperty(refusal, fc.uuid(), (failure, detail) =>
        expectOwnAnswer(body(), answers, failure, detail),
      ),
      {
        // Every code with an answer of its own is tried on every run, and one without.
        examples: [
          [{ kind: "preparation" }, "00000000"],
          [{ kind: "no row" }, "00000000"],
          ...["08006", ...Object.keys(answers)].map((code): [Failure, string] => [
            { code, kind: "error" },
            "00000000",
          ]),
        ],
        numRuns: 200,
      },
    );
  });

  it("reports a failed plain rejection with an answer of its own, and never repeats its error text", async () => {
    const answers: Record<string, [number, string]> = {
      // A specification rejected without its review receipt: a retry cannot succeed.
      "22023": [400, "invalid_input"],
      "40001": [409, "stale_version"],
      "42501": [403, "forbidden"],
      "55000": [409, "mutation_conflict"],
      P0002: [404, "not_found"],
      PT404: [404, "not_found"],
      PT409: [409, "mutation_conflict"],
      PT412: [409, "stale_version"],
    };
    const code = fc.oneof(
      fc.constantFrom(...Object.keys(answers)),
      fc.stringMatching(/^[0-9A-Z]{5}$/),
    );
    await fc.assert(
      fc.asyncProperty(
        code.map((value): Failure => ({ code: value, kind: "error" })),
        fc.uuid(),
        (failure, detail) => expectOwnAnswer(reviewBody("reject"), answers, failure, detail),
      ),
      {
        examples: [
          [{ kind: "preparation" }, "00000000"],
          [{ kind: "no row" }, "00000000"],
          ...["", "08006", ...Object.keys(answers)].map((value): [Failure, string] => [
            { code: value, kind: "error" },
            "00000000",
          ]),
        ],
        numRuns: 100,
      },
    );
  });

  // The job guard refuses with one code and sentence; only its detail says which way the workflow stopped.
  it("names the paused or canceled workflow that refused a decision, and only for that refusal", async () => {
    for (const action of ACTIONS)
      for (const keyed of action === "reject" ? [false, true] : [false]) {
        const submission = {
          requestId: "e1b2c3d4-0001-4000-8000-000000000001",
          expectedReviewRevision: 7,
          selectedThreadIds: [],
        };
        const text = JSON.stringify(
          reviewBody(action, {
            ...(action === "reject" ? { expectedReviewRevision: undefined } : {}),
            ...(keyed ? { feedbackSubmission: submission } : {}),
          }),
        );
        const refuse = (details?: string) =>
          post(text, {
            rpcError: {
              code: "PT409",
              details,
              message: "Workflow execution is paused or canceled.",
            },
          });
        const paused = await refuse("workflow_paused");
        expect({ status: paused.status, ...JSON.parse(paused.json) }).toEqual({
          code: "invalid_state",
          error: `The workflow is paused. A factory manager must resume it before you can ${
            action === "approve" ? "approve" : "request changes"
          }.`,
          reason: "workflow_paused",
          status: 409,
        });
        const stopped = await refuse("workflow_canceled");
        expect({ status: stopped.status, ...JSON.parse(stopped.json) }).toEqual({
          code: "invalid_state",
          error:
            "The workflow was canceled, so no more stages can run. Start a new session to continue.",
          reason: "workflow_canceled",
          status: 409,
        });
        const other = await refuse();
        expect(JSON.parse(other.json)).not.toHaveProperty("reason");
        expect(codeOf(other.json)).toBe(
          action === "approve" ? "blocking_review" : "mutation_conflict",
        );
      }
  });

  it("answers 500 without a write or the database's message when a read before the decision fails", async () => {
    const reads = [
      ["approve", "sessions"],
      ["approve", "workspace_members"],
      ["approve", "pipeline_stages"],
      ["reject", "sessions"],
      ["reject", "workspace_members"],
    ] as const;
    for (const [action, table] of reads) {
      const message = `canceling statement on ${table}`;
      const { calls, json, status } = await post(JSON.stringify(reviewBody(action)), {
        readError: { error: { code: "57014", message }, table },
      });
      expect({
        action,
        code: codeOf(json),
        leaked: json.includes(message),
        status,
        table,
        writes: calls.length,
      }).toEqual({ action, code: "mutation_failed", leaked: false, status: 500, table, writes: 0 });
    }
  });

  // Fix: 602aa53a (#925)
  it("never repeats the database's message when a committed decision cannot be read back", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ACTIONS),
        fc.boolean(),
        fc.string({ minLength: 1 }),
        async (action, feedbackBatch, detail) => {
          const message = `relation "sessions" ${detail}`;
          const { calls, json, status } = await post(JSON.stringify(reviewBody(action)), {
            feedbackBatch,
            rereadError: { code: "57014", message },
          });
          expect(calls).toHaveLength(1);
          const receipt = action === "reject" && feedbackBatch;
          expect({
            answer: receipt
              ? (JSON.parse(json) as Row).reconciliationRequired
              : (JSON.parse(json) as Row).code,
            leaked: json.includes(JSON.stringify(message).slice(1, -1)),
            status,
          }).toEqual({
            answer: receipt ? true : "reconciliation_required",
            leaked: false,
            status: receipt ? 202 : 500,
          });
        },
      ),
      { numRuns: 60 },
    );
  });
});
