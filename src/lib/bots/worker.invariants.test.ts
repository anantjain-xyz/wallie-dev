import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { BOT_TURN_LIMITS, type BotTurnClaim } from "./contracts";
import { runClaimedBotTurn, type BotTurnDependencies } from "./worker";

const id = (slot: number) => "6a700000-0000-4000-8000-" + String(slot).padStart(12, "0");
const turnId = id(1);
const botId = id(2);
const earlierTurn = id(9);

type Row = {
  id: string;
  sequence: number;
  request_id: string;
  author: "user" | "bot" | "system";
  kind: "message" | "tool_step" | "card" | "notice";
  body_md: string;
  payload: Record<string, unknown>;
  turn_id: string | null;
  created_at: string;
};
type LedgerRow = { usage: Usage | null; requested: boolean };
type Usage = { input: number | null; output: number | null; cost: number | null };
type Rpc = (name: string, body: Record<string, unknown>) => Response | null;

const row = (
  sequence: number,
  fields: Partial<Row> & Pick<Row, "author" | "kind" | "body_md">,
): Row => ({
  id: id(10_000 + sequence),
  sequence,
  request_id: id(20_000 + sequence),
  payload: {},
  turn_id: earlierTurn,
  created_at: "2026-12-01T10:00:00.000000+00:00",
  ...fields,
});

/** The bot RPCs and `bot_messages` reads one attempt uses, over rows in memory. */
function botDatabase(log: readonly Row[], memberSequence: number, rpc: Rpc = () => null) {
  const messages = [...log];
  const ledger = new Map<number, LedgerRow>();
  const calls: string[] = [];
  const now = Date.now();
  const claim: BotTurnClaim = {
    turn_id: turnId,
    bot_id: botId,
    workspace_id: id(3),
    owner_member_id: id(4),
    wake_reason: "user_message",
    attempt_count: 1,
    attempt_id: id(5),
    lease_id: id(6),
    lease_expires_at: new Date(now + 90_000).toISOString(),
    deadline_at: new Date(now + 15 * 60_000).toISOString(),
  };

  const answerRpc = (name: string, body: Record<string, unknown>): Response => {
    const number = (value: unknown) => (typeof value === "number" ? value : null);
    switch (name) {
      case "begin_bot_turn":
        return Response.json({
          bot_id: botId,
          bot_name: "Wallie",
          instructions_md: "",
          workspace_id: claim.workspace_id,
          workspace_slug: "acme",
          workspace_name: "Acme",
          owner_member_id: claim.owner_member_id,
          owner_name: "Ada",
          owner_role: "member",
          factories: [],
          encrypted_openrouter_api_key: "ciphertext",
          lease_expires_at: claim.lease_expires_at,
          deadline_at: claim.deadline_at,
          member_message_sequence: memberSequence,
        });
      case "get_bot_thread_summary":
        return Response.json({
          summary: null,
          covers_through_sequence: 0,
          revision: 0,
          written_at: null,
        });
      case "begin_bot_model_call":
        ledger.set(body.p_step as number, { usage: null, requested: false });
        return Response.json({ status: "allowed", replayed: false, call_id: id(7) });
      case "record_bot_model_call": {
        const opened = ledger.get(body.p_step as number);
        if (!opened) return Response.json({ code: "P0002", message: "none" }, { status: 404 });
        opened.usage = {
          input: number(body.p_input_tokens),
          output: number(body.p_output_tokens),
          cost: number(body.p_cost_usd),
        };
        return Response.json({ status: "recorded", replayed: false });
      }
      case "list_bot_owner_sessions":
        return Response.json({ sessions: [], has_more: false });
      case "append_bot_turn_message":
        return Response.json({});
      case "save_bot_thread_summary":
        return Response.json({
          status: "saved",
          replayed: false,
          revision: 1,
          covers_through_sequence: body.p_covers_through_sequence,
        });
      case "finish_bot_turn":
        return Response.json(true);
      case "heartbeat_bot_turn":
        return Response.json(new Date(Date.now() + 90_000).toISOString());
      default:
        throw new Error(`Unexpected RPC ${name}`);
    }
  };

  const matches = (message: Row, params: URLSearchParams) => {
    const values: Record<string, unknown> = { ...message, bot_id: botId };
    return [...params].every(([column, filter]) => {
      if (["select", "order", "limit"].includes(column)) return true;
      const [operator, operand] = filter.split(/\.([\s\S]*)/) as [string, string];
      const value = values[column];
      if (operator === "eq") return String(value) === operand;
      // In SQL a null value matches neither.
      if (operator === "neq") return value !== null && String(value) !== operand;
      if (operator === "not" && operand === "is.null") return value !== null;
      if (operator === "in") return operand.slice(1, -1).split(",").includes(String(value));
      if (operator === "lte") return Number(value) <= Number(operand);
      if (operator === "gte") return Number(value) >= Number(operand);
      if (operator === "lt") return Number(value) < Number(operand);
      if (operator === "gt") return Number(value) > Number(operand);
      throw new Error(`Unexpected filter ${column}=${filter}`);
    });
  };

  const admin = createClient<Database>("https://bots.fixture.test", "service-fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const name = url.pathname.split("/").at(-1)!;
        if (url.pathname.startsWith("/rest/v1/rpc/")) {
          const body = (await request.json()) as Record<string, unknown>;
          calls.push(name);
          return rpc(name, body) ?? answerRpc(name, body);
        }
        // No other queued turn, and no turn that retries one.
        if (name === "bot_turns") return Response.json([]);
        if (name !== "bot_messages") throw new Error(`Unexpected read of ${name}`);
        const found = messages.filter((message) => matches(message, url.searchParams));
        if (request.method === "HEAD")
          return new Response(null, { headers: { "Content-Range": `*/${String(found.length)}` } });
        const direction = url.searchParams.get("order")?.includes("desc") ? -1 : 1;
        found.sort((left, right) => direction * (left.sequence - right.sequence));
        return Response.json(found.slice(0, Number(url.searchParams.get("limit") ?? Infinity)));
      },
    },
  });
  return { admin, claim, calls, ledger };
}

/** One OpenRouter answer, plain or as an event stream: text, or a call of a read tool. */
function answer(reply: { text: string } | { tool: true }, usage: Usage, streamed: boolean) {
  const message =
    "text" in reply
      ? { content: reply.text }
      : {
          content: null,
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "list_sessions", arguments: "{}" },
            },
          ],
        };
  const reported = {
    ...(usage.input === null ? {} : { prompt_tokens: usage.input }),
    ...(usage.output === null ? {} : { completion_tokens: usage.output }),
    ...(usage.cost === null ? {} : { cost: usage.cost }),
  };
  const finish = "text" in reply ? "stop" : "tool_calls";
  if (!streamed)
    return Response.json({
      id: "gen-fixture",
      choices: [{ finish_reason: finish, message: { role: "assistant", ...message } }],
      usage: reported,
    });
  const frames = [
    { choices: [{ index: 0, delta: { role: "assistant", ...message }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: "" }, finish_reason: finish }], usage: reported },
  ];
  return new Response(
    [...frames.map((frame) => JSON.stringify(frame)), "[DONE]"]
      .map((data) => `data: ${data}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

const dependencies = (
  fetcher: typeof fetch,
  streamed = false,
): BotTurnDependencies & { fetcher: typeof fetch } => ({
  fetcher,
  decrypt: () => "sk-or-v1-synthetic0123456789abcdef0123456789",
  model: "acme/fixture",
  ...(streamed ? { replyStream: async () => undefined } : {}),
});

/** A thread of `count` messages, member first and last; the last one is answered. */
const thread = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    row(index + 1, {
      author: index % 2 === 0 || index === count - 1 ? "user" : "bot",
      kind: "message",
      body_md: `m${String(index + 1)}`,
      ...(index === count - 1 ? { turn_id: turnId } : {}),
    }),
  );

const tokens = fc.option(fc.integer({ min: 0, max: 50_000 }), { nil: null, freq: 5 });
/** What one call reports: any axis may be missing, never all of them. */
const usage: fc.Arbitrary<Usage> = fc.record({
  input: fc.integer({ min: 1, max: 50_000 }),
  output: tokens,
  cost: fc.option(
    fc.integer({ min: 0, max: 5_000 }).map((units) => units / 1e6),
    { nil: null, freq: 5 },
  ),
});

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a long bot answer", () => {
  it("is stored within its limit without half of an emoji at the cut, wherever the emoji falls", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 1, max: 5 }),
        fc.boolean(),
        async (before, emoji, streamed) => {
          const limit = BOT_TURN_LIMITS.maxAnswerChars;
          const text = `${"x".repeat(limit - before)}${"\ud83d\ude00".repeat(emoji)}tail`;
          const bodies: string[] = [];
          const db = botDatabase(thread(3), 3, (name, body) => {
            if (name === "append_bot_turn_message") bodies.push(String(body.p_body_md));
            return null;
          });
          const fetcher: typeof fetch = async () =>
            answer({ text }, { input: 1, output: 1, cost: null }, streamed);
          await runClaimedBotTurn(db.admin, db.claim, "node", dependencies(fetcher, streamed));
          expect(bodies).toHaveLength(1);
          expect(bodies[0]!.isWellFormed()).toBe(true);
          const kept = bodies[0]!.replace(/\n\n…$/, "");
          expect(text.startsWith(kept)).toBe(true);
          expect(kept.length).toBeGreaterThanOrEqual(Math.min(limit, text.length) - 1);
          expect(kept.length).toBeLessThanOrEqual(text.length > limit ? limit : text.length);
        },
      ),
      { numRuns: 40, examples: [[1, 1, false]] },
    );
  });
});

describe("bot turn accounting invariants", () => {
  // Fix: 36d42545 (#1299)
  it("opens a ledger row before every model call and completes it with that call's usage, wherever the attempt then loses its lease or fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(usage, { minLength: 5, maxLength: 5 }),
        fc.integer({ min: 0, max: 3 }),
        fc.boolean(),
        // Which later RPC refuses, and every one after it; recording is not fenced by the lease.
        fc.option(
          fc.record({
            at: fc.integer({ min: 0, max: 9 }),
            error: fc.constantFrom(
              { status: 409, code: "PT409" },
              { status: 403, code: "42501" },
              { status: 500, code: "XX000" },
            ),
          }),
          { nil: null, freq: 4 },
        ),
        async (usages, toolSteps, summarizes, fault) => {
          let fenced = 0;
          const db = botDatabase(
            thread(summarizes ? 61 : 3),
            summarizes ? 61 : 3,
            (name): Response | null => {
              if (name === "begin_bot_turn" || name === "record_bot_model_call") return null;
              if (!fault || fenced++ < fault.at) return null;
              return Response.json(
                { code: fault.error.code, message: "fixture" },
                { status: fault.error.status },
              );
            },
          );
          const openedFor: number[] = [];
          const fetcher: typeof fetch = async () => {
            const open = [...db.ledger.values()].filter((entry) => !entry.requested);
            openedFor.push(open.length);
            for (const entry of open) entry.requested = true;
            const call = openedFor.length - 1;
            const reply = call < toolSteps ? { tool: true as const } : { text: "Done." };
            return answer(reply, usages[call]!, false);
          };

          await runClaimedBotTurn(db.admin, db.claim, "node", dependencies(fetcher));

          // Exactly one open row waited for each request, and none stayed open.
          expect(openedFor).toEqual(openedFor.map(() => 1));
          expect([...db.ledger.values()].filter((entry) => entry.requested)).toEqual(
            usages
              .slice(0, openedFor.length)
              .map((reported) => ({ usage: reported, requested: true })),
          );
          if (!fault) expect(openedFor).toHaveLength(toolSteps + (summarizes ? 2 : 1));
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 0c5b5d98 (#1305)
  it("never aborts a model call, an answer or a summary, streamed or not, when the lease is lost during it, and records its usage", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    await fc.assert(
      fc.asyncProperty(
        fc.array(usage, { minLength: 4, maxLength: 4 }),
        fc.oneof(
          fc.record({ call: fc.integer({ min: 0, max: 2 }), summary: fc.constant(false) }),
          fc.record({ call: fc.constant(1), summary: fc.constant(true) }),
        ),
        // The heartbeat answers that the lease is gone, or never answers until it has run out.
        fc.constantFrom("canceled", "unreachable"),
        fc.boolean(),
        async (usages, target, loss, streamed) => {
          let heartbeats = 0;
          const count = target.summary ? 61 : 3;
          const db = botDatabase(thread(count), count, (name) => {
            if (name !== "heartbeat_bot_turn") return null;
            heartbeats++;
            return loss === "canceled"
              ? Response.json(null)
              : Response.json({ code: "XX000", message: "fixture" }, { status: 500 });
          });
          let requests = 0;
          let aborted: boolean | null = null;
          const fetcher: typeof fetch = async (_input, init) => {
            const call = requests++;
            if (call === target.call) {
              // The attempt stops its heartbeat once it knows that the lease is lost.
              for (let before = -1; before !== heartbeats; ) {
                before = heartbeats;
                await vi.advanceTimersByTimeAsync(30_000);
                for (let turn = 0; turn < 20; turn++)
                  await new Promise((resolve) => setImmediate(resolve));
              }
              aborted = init!.signal!.aborted;
              if (aborted) throw init!.signal!.reason;
            }
            // Like the provider, stream only when asked: a summary call never asks.
            const { stream } = JSON.parse(init!.body as string) as { stream?: boolean };
            return answer(
              target.summary || call >= 3 ? { text: "Done." } : { tool: true },
              usages[call]!,
              stream === true,
            );
          };

          await expect(
            runClaimedBotTurn(db.admin, db.claim, "node", dependencies(fetcher, streamed)),
          ).resolves.toBe("lost");

          expect(heartbeats).toBeGreaterThan(0);
          expect(aborted, "the request was aborted").toBe(false);
          expect(requests).toBe(target.call + 1);
          expect([...db.ledger.values()].map((entry) => entry.usage)).toEqual(
            usages.slice(0, target.call + 1),
          );
        },
      ),
      { numRuns: 40 },
    );
  });
});

type Sent = { messages: Array<{ role: string; content: string }> };
type ThreadRecord = {
  type: string;
  outcome?: string;
  notice?: string;
  session?: { number: number };
};

/** Runs one turn over the log and returns what the model was sent. */
async function modelInput(log: readonly Row[], memberSequence: number) {
  const db = botDatabase(log, memberSequence);
  const bodies: Sent[] = [];
  await expect(
    runClaimedBotTurn(
      db.admin,
      db.claim,
      "node",
      dependencies(async (input, init) => {
        bodies.push((await new Request(input, init).json()) as Sent);
        return answer({ text: "Done." }, { input: 1, output: 1, cost: 0 }, false);
      }),
    ),
  ).resolves.toBe("succeeded");
  const [system, ...conversation] = bodies[0]!.messages;
  const block = <T>(key: string) => {
    const line = system!.content.split("\n").find((text) => text.startsWith(`{"${key}":`));
    return line === undefined ? null : (JSON.parse(line) as T);
  };
  return {
    conversation: conversation.map(({ content }) => content).join("\n\n"),
    records:
      block<{ thread_records: Array<{ records: ThreadRecord[] }> }>(
        "thread_records",
      )?.thread_records.flatMap((group) => group.records) ?? [],
    leftOut: block<{
      earlier_messages_not_shown: number;
      at_least_this_many_cards_and_notices_not_shown: number;
    }>("earlier_messages_not_shown") ?? {
      earlier_messages_not_shown: 0,
      at_least_this_many_cards_and_notices_not_shown: 0,
    },
  };
}

const cardRow = (sequence: number, expired: boolean): Row =>
  row(sequence, {
    author: "bot",
    kind: "card",
    body_md: `Cancel the running Build stage of #${String(sequence)}.`,
    payload: {
      card: "session_action",
      version: 1,
      action: "cancel",
      step: 1,
      request_id: id(20_000 + sequence),
      resolution_request_id: id(30_000 + sequence),
      expires_at: `${expired ? "2020" : "2099"}-01-01T00:00:00.000000+00:00`,
      session: {
        id: id(400),
        number: sequence,
        title: "Fix the flaky test",
        path: `/w/acme/sessions/${String(sequence)}`,
        workspace_id: id(3),
        factory_id: id(402),
      },
      expected: { run_id: id(403), cancel_via: "session", stage_slug: "build" },
    },
  });
const resolutionRow = (sequence: number, card: number, outcome: string): Row =>
  row(sequence, {
    author: "system",
    kind: "notice",
    body_md: "",
    request_id: id(30_000 + card),
    turn_id: null,
    payload: {
      code: "card_resolved",
      card_message_id: id(10_000 + card),
      outcome,
      result_code: null,
    },
  });

const step = fc.oneof(
  { weight: 2, arbitrary: fc.record({ do: fc.constantFrom("user" as const, "bot" as const) }) },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant("card" as const), expired: fc.boolean() }),
  },
  {
    weight: 1,
    // A turn stores some notices; a session event stores the others.
    arbitrary: fc.record({ do: fc.constant("notice" as const), ofTurn: fc.boolean() }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("resolve" as const),
      pick: fc.nat(),
      outcome: fc.constantFrom("confirmed", "dismissed", "failed"),
    }),
  },
);
const steps = fc.oneof(
  fc.array(step, { minLength: 1, maxLength: 12 }),
  fc.array(step, { minLength: 25, maxLength: 38 }),
);

describe("bot turn context invariants", () => {
  // Fix: ed49dc99 (#1295)
  it("shows each earlier turn's card with its current outcome, each notice an earlier turn stored, and each resolution and session event before the answered message once, or counts it as left out, in logs of up to 46 rows", async () => {
    await fc.assert(
      fc.asyncProperty(
        steps,
        fc.array(step, { maxLength: 6 }),
        // Now and then a message long enough to push older ones out of the window.
        fc.option(fc.integer({ min: 20_000, max: 59_000 }), { nil: 0, freq: 2 }),
        async (before, after, longest) => {
          const log: Row[] = [row(1, { author: "user", kind: "message", body_md: "First" })];
          const waiting: number[] = [];
          const outcomes = new Map<number, string>();
          const expected: string[] = [];
          const play = (list: typeof before, answered: boolean) => {
            for (const next of list) {
              const sequence = log.length + 1;
              if (next.do === "card") {
                log.push(cardRow(sequence, next.expired));
                waiting.push(sequence);
                outcomes.set(sequence, next.expired ? "expired" : "waiting");
                expected.push(`card ${String(sequence)}`);
              } else if (next.do === "notice") {
                const body = `Notice ${String(sequence)}`;
                const turn_id = next.ofTurn ? earlierTurn : null;
                log.push(
                  row(sequence, { author: "system", kind: "notice", body_md: body, turn_id }),
                );
                if (!answered || next.ofTurn) expected.push(body);
              } else if (next.do === "resolve") {
                if (!waiting.length) continue;
                const [card] = waiting.splice(next.pick % waiting.length, 1);
                log.push(resolutionRow(sequence, card!, next.outcome));
                outcomes.set(card!, next.outcome);
                if (!answered) expected.push(`outcome of ${String(card)}`);
              } else {
                const body = next.do === "user" ? "Another question" : "x".repeat(longest || 5);
                log.push(row(sequence, { author: next.do, kind: "message", body_md: body }));
              }
            }
          };
          play(before, false);
          const newest = log.length + 1;
          log.push(
            row(newest, {
              author: "user",
              kind: "message",
              body_md: "What happened to those?",
              turn_id: turnId,
            }),
          );
          // The member wrote while the earlier turn still ran, so its later rows are shown
          // too. A session event or a resolution after the answered message waits for the
          // next turn, but the card already has its outcome.
          play(after, true);

          const { records, leftOut } = await modelInput(log, newest);

          const shown = records.map((record) => {
            const number = String(record.session?.number);
            if (record.type === "card") return `card ${number}`;
            if (record.type === "card_outcome") return `outcome of ${number}`;
            return record.notice ?? record.type;
          });
          expect(new Set(shown).size, "each once").toBe(shown.length);
          expect(shown.filter((entry) => !expected.includes(entry))).toEqual([]);
          expect(shown.length + leftOut.at_least_this_many_cards_and_notices_not_shown).toBe(
            expected.length,
          );
          for (const { type, outcome, session } of records)
            if (type === "card" || type === "card_outcome")
              expect(outcome).toBe(outcomes.get(session!.number));
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: ed49dc99 (#1295)
  it("tells the model exactly how many messages it is not shown, for every thread length and size, wherever an earlier reply was stored", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            author: fc.constantFrom("user" as const, "bot" as const),
            size: fc.oneof(
              { weight: 8, arbitrary: fc.constant(0) },
              { weight: 1, arbitrary: fc.integer({ min: 10_000, max: 70_000 }) },
            ),
          }),
          { minLength: 0, maxLength: 70 },
        ),
        // What the earlier turn answered after the member had already written again.
        fc.array(fc.oneof(fc.constant(0), fc.integer({ min: 10_000, max: 16_000 })), {
          maxLength: 2,
        }),
        // The member can write again after those replies, for the same turn.
        fc.boolean(),
        async (older, replies, writesAgain) => {
          const log = older.map(({ author, size }, index) =>
            row(index + 1, {
              author,
              kind: "message",
              body_md: `<m${String(index + 1)}>${"x".repeat(size)}`,
            }),
          );
          const ask = () => {
            const sequence = log.length + 1;
            const body = `<m${String(sequence)}>`;
            log.push(
              row(sequence, { author: "user", kind: "message", body_md: body, turn_id: turnId }),
            );
            return sequence;
          };
          let newest = ask();
          // A turn only replies to a member message.
          if (older.some(({ author }) => author === "user"))
            for (const size of replies)
              log.push(
                row(log.length + 1, {
                  author: "bot",
                  kind: "message",
                  body_md: `<m${String(log.length + 1)}>${"x".repeat(size)}`,
                }),
              );
          if (writesAgain) newest = ask();

          const { conversation, leftOut } = await modelInput(log, newest);

          const shown = new Set(conversation.match(/<m\d+>/g));
          expect(shown.has(`<m${String(newest)}>`)).toBe(true);
          const missing = log.filter(({ sequence }) => !shown.has(`<m${String(sequence)}>`));
          expect(leftOut.earlier_messages_not_shown).toBe(missing.length);
        },
      ),
      {
        // A reply that is too long for what the messages around it leave of the window.
        examples: [false, true].map(
          (writesAgain): [{ author: "user"; size: number }[], number[], boolean] => [
            [{ author: "user", size: 70_000 }],
            [16_000],
            writesAgain,
          ],
        ),
        numRuns: 50,
      },
    );
  });
});
