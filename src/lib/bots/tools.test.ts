import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { BOT_TURN_LIMITS } from "./contracts";
import { BOT_TOOL_DEFINITIONS, boundedJson, runBotTool, type BotToolOutcome } from "./tools";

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
      expect(definition.function.description.length).toBeLessThan(600);
    }
  });
});

describe("runBotTool", () => {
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

  it("never logs long argument strings", async () => {
    const { outcome } = await run("list_sessions", { search: "s".repeat(200) }, () =>
      Response.json({ sessions: [], has_more: false }),
    );
    expect(result(outcome).arguments.search).toHaveLength(100);
  });
});

describe("boundedJson", () => {
  const limit = BOT_TURN_LIMITS.maxToolResultChars;

  it("leaves a fitting result alone", () => {
    expect(boundedJson({ items: [1], has_more: false })).toBe('{"items":[1],"has_more":false}');
  });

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
