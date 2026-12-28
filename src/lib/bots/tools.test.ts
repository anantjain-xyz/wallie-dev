import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sessions/generate-title", () => ({
  generateSessionTitle: async () => null,
}));
vi.mock("@/lib/worker/wake", () => ({
  wakeWorker: async () => {},
}));
vi.mock("@/lib/agent-runner/workspace-config", () => ({
  loadWorkspaceAgentConfig: async () => ({
    provider: "claude-code",
    model: "claude-opus-5-5",
    effort: "xhigh",
  }),
}));

import type { Database } from "@/lib/supabase/database.types";

import { BOT_CARD_INPUT_LIMITS, BOT_NOTE_LIMITS, BOT_TURN_LIMITS } from "./contracts";
import {
  BOT_TOOL_DEFINITIONS,
  botToolDefinitions,
  boundedJson,
  runBotTool,
  type BotToolOutcome,
} from "./tools";

const id = (slot: number) => "7b800000-0000-4000-8000-" + String(slot).padStart(12, "0");
const fence = { turnId: id(1), attemptId: id(2), leaseId: id(3) };
const identity = { p_turn_id: id(1), p_attempt_id: id(2), p_lease_id: id(3) };

/** A service-role client whose RPCs answer with `reply`, recording each call. */
function fakeAdmin(reply: (name: string, body: Record<string, unknown>) => Response) {
  const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
  const admin = createClient<Database>("https://bots.fixture.test", "service-fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const name = new URL(request.url).pathname.split("/").at(-1) ?? "";
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ name, body });
        return reply(name, body);
      },
    },
  });
  return { admin, calls };
}

const call = (name: string, args: unknown) => ({
  id: "call_1",
  type: "function" as const,
  function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
});

async function run(name: string, args: unknown, reply: () => Response = () => Response.json({})) {
  const db = fakeAdmin(reply);
  const outcome = await runBotTool(db.admin, fence, call(name, args), new AbortController().signal);
  return { outcome, calls: db.calls };
}

type WriteReply = (rpcName: string, count: number) => Response;

/** Runs a write tool at step 3 of a turn that may write, or may not. */
async function runWrite(
  name: string,
  args: unknown,
  reply: WriteReply = () => Response.json({}),
  writesAllowed = true,
) {
  let count = 0;
  const db = fakeAdmin((rpcName) => reply(rpcName, count++));
  const outcome = await runBotTool(
    db.admin,
    fence,
    call(name, args),
    new AbortController().signal,
    { writesAllowed, step: 3, messageRequestId: id(9), workspaceId: id(8) },
  );
  return { outcome, calls: db.calls };
}

const result = (outcome: BotToolOutcome) => {
  if (outcome.kind !== "result") throw new Error("expected a result");
  return outcome;
};

describe("BOT_TOOL_DEFINITIONS", () => {
  it("declares the six read tools with closed argument objects", () => {
    expect(BOT_TOOL_DEFINITIONS.map(({ function: { name } }) => name)).toEqual([
      "list_sessions",
      "get_session",
      "list_inbox",
      "read_artifact",
      "list_runs",
      "read_conversation",
    ]);
    for (const definition of BOT_TOOL_DEFINITIONS) {
      expect(definition.function.parameters).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
    }
  });
});

describe("runBotTool", () => {
  it("logs a long search without half of the character at the cut", async () => {
    const { outcome } = await run("list_sessions", { search: `${"a".repeat(99)}\u{1F600}b` });
    expect(result(outcome)).toMatchObject({ arguments: { search: "a".repeat(99) } });
  });

  it.each([
    ["list_inbox", {}, "list_bot_owner_inbox", { p_limit: 10 }, "Checked the inbox", {}],
    [
      "list_inbox",
      { kind: "clarification", factory: "payments", limit: 3 },
      "list_bot_owner_inbox",
      { p_kind: "clarification", p_factory_slug: "payments", p_limit: 3 },
      "Checked the inbox for clarifications",
      { kind: "clarification", factory: "payments", limit: 3 },
    ],
    [
      "read_artifact",
      { number: 12 },
      "get_bot_owner_artifact",
      { p_session_number: 12 },
      "Read the latest artifact of #12",
      { number: 12 },
    ],
    [
      "read_artifact",
      { number: 12, stage: "plan" },
      "get_bot_owner_artifact",
      { p_session_number: 12, p_stage_slug: "plan" },
      "Read the plan artifact of #12",
      { number: 12, stage: "plan" },
    ],
    [
      "read_artifact",
      { session_id: id(9), stage: "build", version: 2 },
      "get_bot_owner_artifact",
      { p_session_id: id(9), p_stage_slug: "build", p_version: 2 },
      "Read version 2 of the build artifact of a session",
      { session_id: id(9), stage: "build", version: 2 },
    ],
    [
      "list_runs",
      { number: 7, stage: "build", limit: 5 },
      "list_bot_owner_session_runs",
      { p_session_number: 7, p_stage_slug: "build", p_limit: 5 },
      "Listed the runs of #7",
      { number: 7, stage: "build", limit: 5 },
    ],
    [
      "read_conversation",
      { number: 7, before: 40 },
      "get_bot_owner_session_conversation",
      { p_session_number: 7, p_limit: 15, p_before_sequence: 40 },
      "Read the conversation of #7",
      { number: 7, before: 40 },
    ],
  ] as const)(
    "%s %j calls its RPC as the turn and logs a short summary",
    async (tool, args, rpc, rpcArgs, summary, logged) => {
      const { outcome, calls } = await run(tool, args, () => Response.json({ ok: true }));
      expect(calls).toEqual([{ name: rpc, body: { ...identity, ...rpcArgs } }]);
      expect(result(outcome)).toEqual({
        kind: "result",
        status: "succeeded",
        content: '{"ok":true}',
        summary,
        arguments: logged,
      });
    },
  );

  it.each([
    ["list_inbox", { kind: "failed" }],
    ["list_inbox", { limit: 26 }],
    ["list_inbox", { extra: true }],
    ["read_artifact", {}],
    ["read_artifact", { number: 1, session_id: id(9) }],
    ["read_artifact", { number: 1, version: 0 }],
    ["read_artifact", { number: 1, stage: " " }],
    ["read_artifact", { number: 1, stage: "x".repeat(61) }],
    ["list_runs", { number: 1, limit: 13 }],
    ["list_runs", { session_id: "not-a-uuid" }],
    ["read_conversation", { number: 1, limit: 0 }],
    ["read_conversation", { number: 1, before: 1.5 }],
    ["read_conversation", "not json"],
  ] as const)("%s refuses %j without calling the database", async (tool, args) => {
    const { outcome, calls } = await run(tool, args);
    expect(calls).toEqual([]);
    expect(result(outcome)).toMatchObject({
      status: "failed",
      errorCode: "invalid_arguments",
      arguments: {},
    });
    expect(JSON.parse(result(outcome).content)).toMatchObject({ error: "invalid_arguments" });
  });

  it.each(["list_inbox", "read_artifact", "list_runs", "read_conversation"])(
    "%s stops the turn on a lost lease or revoked owner and maps other errors",
    async (tool) => {
      const args = tool === "list_inbox" ? {} : { number: 3 };
      const error = (code: string, status: number) => () =>
        Response.json({ code, message: "fixture" }, { status });
      expect((await run(tool, args, error("PT409", 409))).outcome).toEqual({
        kind: "stop",
        reason: "lease_lost",
      });
      expect((await run(tool, args, error("42501", 403))).outcome).toEqual({
        kind: "stop",
        reason: "authorization_revoked",
      });
      expect(result((await run(tool, args, error("22023", 400))).outcome).errorCode).toBe(
        "invalid_arguments",
      );
      expect(result((await run(tool, args, error("XX000", 500))).outcome).errorCode).toBe(
        "unavailable",
      );
    },
  );

  it.each(["read_artifact", "list_runs", "read_conversation"])(
    "%s reports an invisible session as not found",
    async (tool) => {
      const { outcome } = await run(tool, { number: 404 }, () => Response.json(null));
      expect(result(outcome)).toMatchObject({ status: "failed", errorCode: "not_found" });
    },
  );

  it("adds the member-facing cause of a recorded run failure and drops unknown ones", async () => {
    const { outcome } = await run("list_runs", { number: 1 }, () =>
      Response.json({
        runs: [
          { status: "error", failure: { code: "timeout", category: "timeout" } },
          { status: "error", failure: { code: "timeout", category: "budget" } },
          { status: "success", failure: null },
        ],
        has_more: false,
      }),
    );
    const runs = JSON.parse(result(outcome).content).runs as Array<{ failure: unknown }>;
    expect(runs.map(({ failure }) => failure)).toEqual([
      {
        code: "timeout",
        category: "timeout",
        cause: "The run exceeded its time limit or stopped reporting activity.",
      },
      null,
      null,
    ]);
  });

  // What the RPCs return for a stopped, failed, rerunning and rejected session.
  it.each([
    ["canceled", "rejected", "canceled"],
    ["error", "failed", "failed"],
    ["running", "in_progress", "in_progress"],
    ["success", "rejected", "rejected"],
    [null, "rejected", "rejected"],
  ] as const)(
    "reports a session at rejected whose latest run is %s as the web app does",
    async (run_status, database_status, expected) => {
      const session = { number: 5, phase_status: "rejected", status: database_status };
      const listed = await run("list_sessions", { status: "rejected" }, () =>
        Response.json({
          sessions: [{ ...session, latest_run_status: run_status }],
          has_more: false,
        }),
      );
      expect(JSON.parse(result(listed.outcome).content)).toEqual({
        sessions: [{ ...session, status: expected, latest_run_status: run_status }],
        has_more: false,
      });

      const latest_run = run_status && { status: run_status };
      const read = await run("get_session", { number: 5 }, () =>
        Response.json({ ...session, latest_run }),
      );
      expect(JSON.parse(result(read.outcome).content)).toEqual({
        ...session,
        status: expected,
        latest_run,
      });

      // list_runs returns the phase status and the runs, newest first.
      const runs = run_status ? [{ status: run_status }, { status: "error" }] : [];
      const reply = () =>
        Response.json({ session: { number: 5, status: "rejected" }, runs, has_more: false });
      const all = await run("list_runs", { number: 5 }, reply);
      expect(JSON.parse(result(all.outcome).content).session).toEqual({
        number: 5,
        status: expected,
      });
      // One stage's newest run may not be the session's latest.
      const stage = await run("list_runs", { number: 5, stage: "plan" }, reply);
      expect(JSON.parse(result(stage.outcome).content).session.status).toBe("rejected");
    },
  );

  it("never logs long argument strings", async () => {
    const { outcome } = await run("list_sessions", { search: "s".repeat(200) }, () =>
      Response.json({ sessions: [], has_more: false }),
    );
    expect(result(outcome).arguments.search).toHaveLength(100);
  });
});

describe("boundedJson", () => {
  const limit = BOT_TURN_LIMITS.maxToolResultChars;

  it("shortens an artifact body and marks it truncated", () => {
    const text = boundedJson({
      session: { number: 1 },
      artifact: { version: 2, body_md: "x".repeat(20_000), truncated: false },
      stages: [],
    });
    expect(text.length).toBeLessThanOrEqual(limit);
    const parsed = JSON.parse(text);
    expect(parsed.artifact).toMatchObject({ version: 2, truncated: true });
    expect(parsed.artifact.body_md.length).toBeGreaterThan(limit - 200);
    expect(parsed.session).toEqual({ number: 1 });
  });

  it("drops the oldest conversation messages and the last list entries", () => {
    const messages = Array.from({ length: 20 }, (_, index) => ({
      sequence: index + 1,
      body_md: "m".repeat(1_000),
    }));
    const conversation = JSON.parse(boundedJson({ messages, has_more: false }));
    expect(conversation.has_more).toBe(true);
    expect(conversation.messages.at(-1).sequence).toBe(20);
    expect(conversation.messages[0].sequence).toBeGreaterThan(1);

    const runs = JSON.parse(boundedJson({ runs: messages, has_more: false, totals: { runs: 20 } }));
    expect(runs.runs[0].sequence).toBe(1);
    expect(runs.has_more).toBe(true);
    expect(runs.totals).toEqual({ runs: 20 });
  });

  it("refuses a result it cannot fit", () => {
    expect(boundedJson({ blob: "x".repeat(limit) })).toBe('{"error":"result_too_large"}');
  });
});

describe("propose_session_action", () => {
  const propose = (args: unknown, reply?: WriteReply, writesAllowed?: boolean) =>
    runWrite("propose_session_action", args, reply, writesAllowed);

  it("is offered only on turns that may write, with a closed argument object", () => {
    expect(botToolDefinitions(false)).toBe(BOT_TOOL_DEFINITIONS);
    const write = botToolDefinitions(true).find(
      ({ function: { name } }) => name === "propose_session_action",
    )!;
    expect(write.function.parameters).toMatchObject({
      required: ["action", "number"],
      additionalProperties: false,
    });
  });

  it("is an unknown tool on a turn that may not write", async () => {
    const { outcome, calls } = await propose(
      { action: "archive", number: 4 },
      () => Response.json({}),
      false,
    );
    expect(result(outcome).errorCode).toBe("unknown_tool");
    expect(calls).toEqual([]);
  });

  it.each([
    [{ action: "delete", number: 4 }],
    [{ action: "archive" }],
    [{ action: "archive", number: 0 }],
    [{ action: "archive", number: 4, feedback: "x" }],
  ])("rejects invalid arguments %j without calling the RPC", async (args) => {
    const { outcome, calls } = await propose(args, () => Response.json({}));
    expect(result(outcome)).toMatchObject({ status: "failed", errorCode: "invalid_arguments" });
    expect(result(outcome).stored).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("passes the step and its message request id", async () => {
    const { outcome, calls } = await propose({ action: "cancel", number: 4 }, () =>
      Response.json({
        status: "confirmation_requested",
        card: { message_id: id(10) },
        session: { number: 4, title: "T", path: "/w/acme/sessions/4" },
      }),
    );
    expect(calls[0]!.body).toEqual({
      ...identity,
      p_step: 3,
      p_message_request_id: id(9),
      p_action: "cancel",
      p_session_number: 4,
    });
    expect(result(outcome)).toMatchObject({
      status: "succeeded",
      stored: "card",
      summary: "Proposed stopping #4",
      arguments: { action: "cancel", number: 4 },
    });
  });

  it.each([
    "not_found",
    "invalid_state",
    "not_allowed",
    "budget_exhausted",
    "limit_reached",
    "not_allowed_on_this_turn",
  ])("maps the refusal %s to a failed result with that code", async (code) => {
    const { outcome } = await propose({ action: "retry", number: 4 }, () =>
      Response.json({ status: "refused", code, reason: "why" }),
    );
    expect(result(outcome)).toMatchObject({ status: "failed", errorCode: code });
    expect(result(outcome).stored).toBeUndefined();
    expect(JSON.parse(result(outcome).content)).toEqual({ status: "refused", code, reason: "why" });
  });

  it("maps fence errors and conflicts to stops", async () => {
    for (const [code, reason] of [
      ["PT409", "lease_lost"],
      ["42501", "authorization_revoked"],
      ["P0005", "message_conflict"],
    ] as const) {
      const { outcome } = await propose({ action: "archive", number: 4 }, () =>
        Response.json({ code, message: "x" }, { status: 400 }),
      );
      expect(outcome).toEqual({ kind: "stop", reason });
    }
  });
});

describe("start_session", () => {
  const started = () =>
    Response.json({
      status: "started",
      session: { number: 41, title: "CSV export", path: "/w/acme/sessions/41" },
      factory: { slug: "platform", name: "Platform" },
    });
  const args = { factory: "platform", title: "CSV export", prompt: "Export reports as CSV." };

  it("starts the session with one RPC and logs the factory and lengths, not the text", async () => {
    const { outcome, calls } = await runWrite("start_session", args, started);
    expect(calls).toEqual([
      {
        name: "start_bot_session",
        body: {
          ...identity,
          p_step: 3,
          p_message_request_id: id(9),
          p_factory: "platform",
          p_title: "CSV export",
          p_prompt: "Export reports as CSV.",
          p_provider: "claude-code",
          p_model: "claude-opus-5-5",
        },
      },
    ]);
    const outcomeResult = result(outcome);
    expect(outcomeResult).toMatchObject({
      status: "succeeded",
      stored: "notice",
      summary: "Started session #41 in platform",
      arguments: { factory: "platform", title_chars: 10, prompt_chars: 22 },
    });
    expect(JSON.parse(outcomeResult.content)).toMatchObject({
      status: "started",
      session: { number: 41, path: "/w/acme/sessions/41" },
      factory: { slug: "platform", name: "Platform" },
    });
    expect(JSON.stringify(outcomeResult)).not.toContain("Export reports");
  });

  it("omits an absent title", async () => {
    const { calls } = await runWrite(
      "start_session",
      { factory: "default", prompt: "Fix it." },
      started,
    );
    expect(calls[0]!.body).toMatchObject({ p_factory: "default", p_prompt: "Fix it." });
    expect(calls[0]!.body).not.toHaveProperty("p_title");
  });

  it("passes a refusal through as a failed step: nothing was stored", async () => {
    const refusal = { status: "refused", code: "invalid_state", reason: "factory_archived" };
    const { outcome, calls } = await runWrite("start_session", args, () => Response.json(refusal));
    const outcomeResult = result(outcome);
    expect(outcomeResult).toMatchObject({
      status: "failed",
      errorCode: "invalid_state",
      summary: "Could not start a session in platform",
    });
    expect(outcomeResult.stored).toBeUndefined();
    expect(JSON.parse(outcomeResult.content)).toEqual(refusal);
    expect(calls).toHaveLength(1);
  });

  it("retries an unknown outcome once with the same inputs", async () => {
    let count = 0;
    const { outcome, calls } = await runWrite("start_session", args, () =>
      count++ === 0 ? Response.json({ message: "fixture" }, { status: 503 }) : started(),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(result(outcome).stored).toBe("notice");
  });

  it("after two unknown outcomes says so and forbids another start", async () => {
    const { outcome, calls } = await runWrite("start_session", args, () =>
      Response.json({ message: "fixture" }, { status: 503 }),
    );
    expect(calls).toHaveLength(2);
    expect(result(outcome)).toMatchObject({
      status: "failed",
      stored: "unknown",
      errorCode: "unavailable",
    });
    expect(result(outcome).content).toContain("Do not start it again in this turn");
  });

  it.each([
    ["PT409", 409, "lease_lost"],
    ["42501", 403, "authorization_revoked"],
    ["P0005", 400, "message_conflict"],
  ] as const)("stops the turn on %s", async (code, status, reason) => {
    const { outcome } = await runWrite("start_session", args, () =>
      Response.json({ code, message: "fixture" }, { status }),
    );
    expect(outcome).toEqual({ kind: "stop", reason });
  });
});

describe("text card tools", () => {
  const stored =
    (extra: Record<string, unknown>): WriteReply =>
    () =>
      Response.json({
        status: "confirmation_requested",
        card: { message_id: id(10) },
        ...extra,
      });
  const sessionFour = { session: { number: 4, title: "T", path: "/w/acme/sessions/4" } };
  const feedback = "Split the migration in two.\n\t- add the column\n\t- backfill it";

  it("offers three more tools on writing turns only, each with one bounded text field", () => {
    const names = botToolDefinitions(true).map(({ function: { name } }) => name);
    expect(names.slice(-6, -2)).toEqual([
      "propose_session_action",
      "propose_request_changes",
      "propose_clarification_answer",
      "start_session",
    ]);
    expect(botToolDefinitions(false).map(({ function: { name } }) => name)).not.toContain(
      "start_session",
    );
    const parameters = (name: string) =>
      botToolDefinitions(true).find((tool) => tool.function.name === name)!.function.parameters;
    expect(parameters("propose_request_changes")).toMatchObject({
      required: ["number", "feedback"],
      additionalProperties: false,
      properties: { feedback: { type: "string", maxLength: BOT_CARD_INPUT_LIMITS.feedback } },
    });
    expect(parameters("propose_clarification_answer")).toMatchObject({
      required: ["number", "answer"],
      additionalProperties: false,
      properties: { answer: { type: "string", maxLength: 2_000 } },
    });
    expect(parameters("start_session")).toMatchObject({
      required: ["factory", "prompt"],
      additionalProperties: false,
      properties: { title: { maxLength: 200 }, prompt: { maxLength: 6_000 } },
    });
  });

  it.each(["propose_request_changes", "propose_clarification_answer", "start_session"])(
    "%s is an unknown tool on a turn that may not write",
    async (name) => {
      const { outcome, calls } = await runWrite(
        name,
        { number: 4, feedback: "x", answer: "x", factory: "f", prompt: "x" },
        undefined,
        false,
      );
      expect(result(outcome).errorCode).toBe("unknown_tool");
      expect(calls).toEqual([]);
    },
  );

  it("sends request_changes with the feedback as input and logs only its length", async () => {
    const { outcome, calls } = await runWrite(
      "propose_request_changes",
      { number: 4, feedback: `  ${feedback.replaceAll("\n", "\r\n")}\n` },
      stored(sessionFour),
    );
    expect(calls[0]!.body).toEqual({
      ...identity,
      p_step: 3,
      p_message_request_id: id(9),
      p_action: "request_changes",
      p_session_number: 4,
      p_input: { feedback },
    });
    const outcomeResult = result(outcome);
    expect(outcomeResult).toMatchObject({
      status: "succeeded",
      stored: "card",
      summary: "Proposed requesting changes to #4",
      arguments: { action: "request_changes", number: 4, feedback_chars: [...feedback].length },
    });
    expect(JSON.stringify(outcomeResult.arguments) + outcomeResult.summary).not.toContain("Split");
    expect(JSON.parse(outcomeResult.content)).toMatchObject({
      status: "confirmation_requested",
      session: sessionFour.session,
    });
    expect(outcomeResult.content).not.toContain("Split");
  });

  it("sends answer_clarification with the answer as input", async () => {
    const { outcome, calls } = await runWrite(
      "propose_clarification_answer",
      { number: 8, answer: "Postgres." },
      stored({ session: { number: 8, title: "T", path: "/w/acme/sessions/8" } }),
    );
    expect(calls[0]!.body).toMatchObject({
      p_action: "answer_clarification",
      p_session_number: 8,
      p_input: { answer: "Postgres." },
    });
    expect(result(outcome)).toMatchObject({
      summary: "Proposed answering the question on #8",
      arguments: { action: "answer_clarification", number: 8, answer_chars: 9 },
    });
  });

  it.each([
    ["propose_request_changes", { number: 4 }],
    ["propose_request_changes", { number: 4, feedback: "   " }],
    ["propose_request_changes", { number: 4, feedback: "é".repeat(4_001) }],
    ["propose_request_changes", { number: 4, feedback: "x", answer: "y" }],
    ["propose_clarification_answer", { number: 4, answer: "a".repeat(2_001) }],
    ["propose_clarification_answer", { answer: "a" }],
    ["start_session", { factory: "default" }],
    ["start_session", { factory: "default", prompt: "p".repeat(6_001) }],
    ["start_session", { factory: "default", prompt: "p", title: "t".repeat(201) }],
    ["start_session", { factory: "default", prompt: "p", title: " " }],
    ["start_session", { factory: "default", prompt: "p", number: 3 }],
  ])("%s refuses %j before calling the RPC, never shortening text", async (name, args) => {
    const { outcome, calls } = await runWrite(name, args);
    expect(result(outcome)).toMatchObject({ status: "failed", errorCode: "invalid_arguments" });
    expect(calls).toEqual([]);
  });

  it("counts the limit in code points, as the routes do", async () => {
    const { calls } = await runWrite(
      "propose_request_changes",
      { number: 4, feedback: "😀".repeat(BOT_CARD_INPUT_LIMITS.feedback) },
      stored(sessionFour),
    );
    expect(calls).toHaveLength(1);
  });

  it("passes the database's invalid_arguments refusal with its reason through", async () => {
    const refusal = {
      status: "refused",
      code: "invalid_arguments",
      reason: "feedback_invisible_characters",
    };
    const { outcome } = await runWrite(
      "propose_request_changes",
      { number: 4, feedback: "Hidden\u200btext" },
      () => Response.json(refusal),
    );
    expect(result(outcome)).toMatchObject({
      status: "failed",
      errorCode: "invalid_arguments",
      summary: "Could not propose requesting changes to #4",
    });
    expect(JSON.parse(result(outcome).content)).toEqual(refusal);
    expect(result(outcome).stored).toBeUndefined();
  });
});

describe("memory tools", () => {
  const note = "The member only reviews the payments factory.";
  const saved = () => Response.json({ status: "saved", note: { id: id(20), note } });

  it("offers remember and forget on writing turns only, with a bounded one-line note", () => {
    const names = botToolDefinitions(true).map(({ function: { name } }) => name);
    expect(names.slice(-2)).toEqual(["remember", "forget"]);
    const readOnly = botToolDefinitions(false).map(({ function: { name } }) => name);
    expect(readOnly).not.toContain("remember");
    expect(readOnly).not.toContain("forget");
    const parameters = (name: string) =>
      botToolDefinitions(true).find((tool) => tool.function.name === name)!.function.parameters;
    expect(parameters("remember")).toMatchObject({
      required: ["note"],
      additionalProperties: false,
      properties: { note: { type: "string", maxLength: BOT_NOTE_LIMITS.maxChars } },
    });
    expect(parameters("forget")).toMatchObject({
      required: ["note_id"],
      additionalProperties: false,
    });
  });

  it("refuses both on a turn that may not write, without calling an RPC", async () => {
    for (const [name, args] of [
      ["remember", { note }],
      ["forget", { note_id: id(20) }],
    ] as const) {
      const { outcome, calls } = await runWrite(name, args, saved, false);
      expect(result(outcome)).toMatchObject({ status: "failed", errorCode: "unknown_tool" });
      expect(calls).toEqual([]);
    }
  });

  it("saves through save_bot_note as the step's message, logging the length and never the text", async () => {
    const { outcome, calls } = await runWrite("remember", { note: `  ${note} ` }, saved);
    expect(calls).toEqual([
      {
        name: "save_bot_note",
        body: { ...identity, p_step: 3, p_message_request_id: id(9), p_note: note },
      },
    ]);
    const done = result(outcome);
    expect(done).toMatchObject({
      status: "succeeded",
      stored: "notice",
      summary: "Saved a note",
      arguments: { note_chars: note.length },
    });
    expect(JSON.stringify([done.summary, done.arguments])).not.toContain("payments");
    expect(JSON.parse(done.content)).toMatchObject({
      status: "saved",
      note: { id: id(20), note },
    });
  });

  it("forgets through forget_bot_note by id", async () => {
    const { outcome, calls } = await runWrite("forget", { note_id: id(20).toUpperCase() }, () =>
      Response.json({ status: "forgotten", note: { id: id(20), note } }),
    );
    expect(calls).toEqual([
      {
        name: "forget_bot_note",
        body: { ...identity, p_step: 3, p_message_request_id: id(9), p_note_id: id(20) },
      },
    ]);
    expect(result(outcome)).toMatchObject({
      status: "succeeded",
      stored: "notice",
      summary: "Forgot a note",
      arguments: { note_id: id(20) },
    });
  });

  it("rejects bad arguments before any RPC", async () => {
    for (const [name, args] of [
      ["remember", { note: "   " }],
      ["remember", { note: "x".repeat(BOT_NOTE_LIMITS.maxChars + 1) }],
      ["remember", { note, extra: true }],
      ["forget", { note_id: "note-3" }],
      ["forget", {}],
    ] as const) {
      const { outcome, calls } = await runWrite(name, args, saved);
      expect(result(outcome)).toMatchObject({ status: "failed", errorCode: "invalid_arguments" });
      expect(calls).toEqual([]);
    }
  });

  it.each(["duplicate", "limit_reached", "memory_full", "invalid_arguments", "not_found"])(
    "maps the refusal %s to a failed result with that code, writing nothing",
    async (code) => {
      const { outcome } = await runWrite("remember", { note }, () =>
        Response.json({ status: "refused", code, note_id: id(21) }),
      );
      const failed = result(outcome);
      expect(failed).toMatchObject({
        status: "failed",
        errorCode: code,
        summary: "Could not save a note",
      });
      expect(failed.stored).toBeUndefined();
      expect(JSON.parse(failed.content)).toEqual({ status: "refused", code, note_id: id(21) });
    },
  );

  it("gives the second attempt its own time after the first times out", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    timeout.mockReturnValueOnce(AbortSignal.abort(new DOMException("timed out", "TimeoutError")));
    const { outcome } = await runWrite("remember", { note }, saved);
    timeout.mockRestore();
    expect(result(outcome).stored).toBe("notice");
  });

  it("retries an unknown outcome once with the same inputs, then burns the step", async () => {
    const retried = await runWrite("remember", { note }, (_rpcName, count) =>
      count === 0 ? Response.json({ message: "x" }, { status: 503 }) : saved(),
    );
    expect(retried.calls).toHaveLength(2);
    expect(retried.calls[0]).toEqual(retried.calls[1]);
    expect(result(retried.outcome).stored).toBe("notice");

    const unknown = await runWrite("remember", { note }, () =>
      Response.json({ message: "x" }, { status: 503 }),
    );
    expect(result(unknown.outcome)).toMatchObject({ stored: "unknown", errorCode: "unavailable" });
    expect(result(unknown.outcome).content).toContain("Do not try this again in this turn");
  });

  it("maps fence errors and conflicts to stops", async () => {
    for (const [code, reason] of [
      ["PT409", "lease_lost"],
      ["42501", "authorization_revoked"],
      ["P0005", "message_conflict"],
    ] as const) {
      const { outcome } = await runWrite("forget", { note_id: id(20) }, () =>
        Response.json({ code, message: "x" }, { status: 400 }),
      );
      expect(outcome).toEqual({ kind: "stop", reason });
    }
  });
});
