import "server-only";

import type {
  BotSummary,
  BotThreadMessage,
  BotThreadPage,
  BotTurnView,
} from "@/features/bots/bot-thread-contracts";
import { type BotMessageRow, serializeBotMessage } from "@/features/bots/bot-thread.server";
import {
  BOT_TURN_ERROR_DETAILS,
  BOT_TURN_STOPPED_ERROR_CODE,
  botNoticeCode,
  type BotTurnErrorCode,
} from "@/lib/bots/contracts";
import type { Json } from "@/lib/supabase/database.types";

import { FIXTURE_BOT_IDS } from "./fixture-bot-list";

/**
 * Threads for `/dev/bots/thread`: one per state of the conversation, through
 * the same serializer as the real thread. Times count back from the request,
 * so the day lines read "Yesterday" and "Today" whenever the page is opened.
 */

export const THREAD_STATES = [
  "conversation",
  "working",
  "thinking",
  "stopped",
  "stop-failed",
  "failed",
  "long",
  "empty",
  "empty-custom",
  "archived",
  "archived-empty",
  "custom",
] as const;
export type ThreadState = (typeof THREAD_STATES)[number];

export type ThreadFixture = {
  page: BotThreadPage;
  /** What arrives when the fixture's "Deliver the reply" is pressed. */
  arrival: BotThreadPage | null;
  /** This tab's Stop requests, by turn id. */
  stops?: Record<string, { phase: "failed"; error: "network" }>;
};

const wallie: BotSummary = {
  id: FIXTURE_BOT_IDS.wallie,
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
};
const release: BotSummary = {
  id: FIXTURE_BOT_IDS.research,
  name: "Release watcher",
  status: "active",
  isDefault: false,
  job: "Watches release sessions and flags blockers.",
  look: "sparky",
  color: "orange",
};

const pad = (n: number) => String(n).padStart(12, "0");
const turnId = (n: number) => `00000000-0000-4000-8000-${pad(9000 + n)}`;

function thread(now: number) {
  let sequence = 0;
  const messages: BotThreadMessage[] = [];
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  function add(
    minutesAgo: number,
    turn: string | null,
    fields: {
      author: BotMessageRow["author"];
      kind: BotMessageRow["kind"];
      body_md: string;
      payload?: Json;
    },
  ) {
    sequence += 1;
    const message = serializeBotMessage({
      id: `00000000-0000-4000-9000-${pad(sequence)}`,
      sequence,
      request_id: `00000000-0000-4000-a000-${pad(sequence)}`,
      turn_id: turn,
      created_at: at(minutesAgo),
      payload: {},
      ...fields,
    });
    messages.push(message);
    return message;
  }
  let step = 0;
  return {
    at,
    messages,
    user: (minutesAgo: number, turn: string, text: string) =>
      add(minutesAgo, turn, { author: "user", kind: "message", body_md: text }),
    reply: (minutesAgo: number, turn: string, markdown: string) =>
      add(minutesAgo, turn, {
        author: "bot",
        kind: "message",
        body_md: markdown,
        payload: { final: true, model: "openrouter/auto", step: step++ },
      }),
    tool: (
      minutesAgo: number,
      turn: string,
      name: string,
      summary: string,
      args: Record<string, string | number>,
      failed?: "not_found",
    ) =>
      add(minutesAgo, turn, {
        author: "bot",
        kind: "tool_step",
        body_md: summary,
        payload: {
          tool: name,
          arguments: args,
          status: failed ? "failed" : "succeeded",
          ...(failed ? { error_code: failed } : {}),
          step: step++,
        },
      }),
    failure: (minutesAgo: number, turn: string, code: BotTurnErrorCode) =>
      add(minutesAgo, turn, {
        author: "system",
        kind: "notice",
        body_md: BOT_TURN_ERROR_DETAILS[code],
        payload: { code: botNoticeCode(code), error_code: code, final: true, step: step++ },
      }),
  };
}

function turn(
  id: string,
  status: BotTurnView["status"],
  queuedAt: string,
  error: [string, string] | null = null,
): BotTurnView {
  return {
    id,
    status,
    errorCode: error?.[0] ?? null,
    errorDetail: error?.[1] ?? null,
    queuedAt,
    retryOfTurnId: null,
    updatedAt: queuedAt,
  };
}

const ANSWER = `Two sessions need you right now:

1. **#142 Fix flaky checkout test** is waiting for your review of the *Plan*.
2. **#139 Add CSV export** asked which order the columns should be in.

Everything else is running normally.`;

const WHY = `The Build run of **#131 Migrate billing webhooks** timed out waiting for the payments sandbox to start. It failed the same way twice.

The sandbox came back ten minutes ago, so one retry is worth it. If it fails again, the timeout itself needs raising.`;

/** Yesterday's exchange and this morning's, which most states start from. */
function history(t: ReturnType<typeof thread>, offset = 0) {
  const a = turnId(1);
  const b = turnId(2);
  t.user(26 * 60 + offset, a, "Why did #131 fail?");
  t.tool(26 * 60 - 0.2 + offset, a, "list_runs", "Listed the runs of #131", { number: 131 });
  t.tool(26 * 60 - 0.4 + offset, a, "read_conversation", "Read the conversation of #131", {
    number: 131,
  });
  t.reply(26 * 60 - 1 + offset, a, WHY);
  t.user(40 + offset, b, "Which of my sessions are waiting on me?");
  t.tool(39.6 + offset, b, "list_inbox", "Checked the inbox", {});
  t.tool(39.4 + offset, b, "read_artifact", "Read the Plan of #142", {
    number: 142,
    stage: "plan",
  });
  t.tool(39.2 + offset, b, "get_session", "Read session #1390", { number: 1390 }, "not_found");
  t.reply(39 + offset, b, ANSWER);
  return [turn(a, "succeeded", t.at(26 * 60 + offset)), turn(b, "succeeded", t.at(40 + offset))];
}

const page = (
  bot: BotSummary,
  messages: BotThreadMessage[],
  turns: BotTurnView[],
): BotThreadPage => ({ bot, messages, turns, hasOlder: false, hasMoreNewer: false });

export function threadFixture(state: ThreadState, now: number): ThreadFixture {
  const t = thread(now);
  const c = turnId(3);
  switch (state) {
    case "conversation":
    case "custom": {
      const turns = history(t);
      return {
        page: page(state === "custom" ? release : wallie, t.messages, turns),
        arrival: null,
      };
    }
    case "working":
    case "stop-failed":
    case "thinking": {
      const turns = history(t);
      t.user(1, c, "Why did #139 time out, and what did it cost?");
      if (state !== "thinking") {
        t.tool(0.8, c, "list_runs", "Listed the runs of #139", { number: 139 });
        t.tool(0.5, c, "read_conversation", "Reading the conversation of #139", {
          number: 139,
          before: 41,
        });
      }
      const before = [...t.messages];
      const running = turn(c, state === "thinking" ? "queued" : "running", t.at(1));
      t.reply(
        0,
        c,
        "The Build run of **#139** hit the 30-minute limit while the importer replayed 2.1 million rows. It cost **$0.84** in model calls, about twice a normal run.\n\nSplitting the replay into batches would keep it under the limit.",
      );
      return {
        page: page(wallie, before, [...turns, running]),
        arrival: page(wallie, t.messages, [
          { ...running, status: "succeeded", updatedAt: t.at(0) },
        ]),
        stops: state === "stop-failed" ? { [c]: { phase: "failed", error: "network" } } : undefined,
      };
    }
    case "stopped": {
      const turns = history(t);
      t.user(3, c, "Draft a summary of every session that touched billing this quarter.");
      t.tool(2.8, c, "list_sessions", "Listed sessions matching “billing”", { search: "billing" });
      return {
        page: page(wallie, t.messages, [
          ...turns,
          turn(c, "canceled", t.at(3), [BOT_TURN_STOPPED_ERROR_CODE, "You stopped this reply."]),
        ]),
        arrival: null,
      };
    }
    case "failed": {
      const turns = history(t);
      t.user(2, c, "Summarize what my sessions did today.");
      t.failure(1.5, c, "provider_unavailable");
      return {
        page: page(wallie, t.messages, [
          ...turns,
          turn(c, "failed", t.at(2), [
            "provider_unavailable",
            BOT_TURN_ERROR_DETAILS.provider_unavailable,
          ]),
        ]),
        arrival: null,
      };
    }
    case "long": {
      const turns: BotTurnView[] = [];
      const questions = [
        ["Which sessions failed this week?", "Two failed: **#131** in Build and **#128** in Plan."],
        ["Why did #128 fail?", "Its plan exceeded the token budget. A smaller plan would fit."],
        ["What's waiting on me?", "Only **#142**: the Plan is ready for your review."],
        [
          "Summarize #142's plan.",
          "- Retries the payment step on gateway timeouts.\n- Adds a test for it.\n- Keeps the 8-second timeout.",
        ],
        [
          "Is the 8-second timeout safe?",
          "Staging sees p99 of 6.1 seconds, so it is tight but safe.",
        ],
        [
          "Which sessions touched the importer?",
          "**#147** is building; **#128** changed its batch size.",
        ],
        ["How much did my sessions cost today?", "About **$4.20** across 11 runs."],
        ["Anything new since lunch?", "**#150** finished and **#139** asked a question."],
      ];
      for (let index = 0; index < 24; index += 1) {
        const id = turnId(100 + index);
        const minutesAgo = (24 - index) * 75;
        const [question, answer] = questions[index % questions.length]!;
        t.user(minutesAgo, id, question!);
        if (index % 3 === 0) {
          t.tool(minutesAgo - 0.3, id, "list_sessions", "Listed your sessions", { limit: 25 });
        }
        t.reply(minutesAgo - 0.6, id, answer!);
        turns.push(turn(id, "succeeded", t.at(minutesAgo)));
      }
      const next = turnId(200);
      t.user(0.2, next, "And what changed in #142 since v1?");
      const asked = [...t.messages];
      const running = turn(next, "running", t.at(0.2));
      t.reply(
        0,
        next,
        "Version 2 retries only on gateway timeouts; version 1 retried every failure.",
      );
      return {
        page: page(wallie, asked, [...turns, running]),
        arrival: page(wallie, t.messages, [
          { ...running, status: "succeeded", updatedAt: t.at(0) },
        ]),
      };
    }
    case "empty":
      return { page: page(wallie, [], []), arrival: null };
    case "empty-custom":
      return { page: page(release, [], []), arrival: null };
    case "archived":
    case "archived-empty": {
      const archived: BotSummary = {
        ...release,
        name: "Old triage",
        job: "Sorted incoming failures last quarter.",
        look: "boxy",
        color: "slate",
        status: "archived",
      };
      if (state === "archived-empty") return { page: page(archived, [], []), arrival: null };
      const a = turnId(4);
      t.user(20 * 24 * 60, a, "Anything new failing?");
      t.tool(20 * 24 * 60 - 0.4, a, "list_sessions", "Listed failed sessions", {
        status: "failed",
      });
      t.reply(20 * 24 * 60 - 1, a, "Nothing new since Friday.");
      return {
        page: page(archived, t.messages, [turn(a, "succeeded", t.at(20 * 24 * 60))]),
        arrival: null,
      };
    }
  }
}
