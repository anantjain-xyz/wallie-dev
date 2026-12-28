import "server-only";

import type {
  BotSummary,
  BotThreadMessage,
  BotThreadPage,
  BotTurnView,
} from "@/features/bots/bot-thread-contracts";
import type { BotImageDraft } from "@/features/bots/bot-image-drafts";
import type { BotCardLocalState, BotThreadAction } from "@/features/bots/bot-thread-state";
import { type BotMessageRow, serializeBotMessage } from "@/features/bots/bot-thread.server";
import {
  BOT_TURN_ERROR_DETAILS,
  BOT_TURN_STOPPED_ERROR_CODE,
  botNoticeCode,
  type BotCardOutcome,
  type BotSessionCardAction,
  type BotTurnErrorCode,
} from "@/lib/bots/contracts";
import type { Json } from "@/lib/supabase/database.types";

import { FIXTURE_BOT_IDS, FIXTURE_WALLIE } from "./fixture-bot-list";

/**
 * Threads for `/dev/bots/thread`: one per state of the conversation, through
 * the same serializer as the real thread. Times count back from the request,
 * so the day lines read "Yesterday" and "Today" whenever the page is opened.
 */

export const THREAD_STATES = [
  "conversation",
  "working",
  "thinking",
  "streaming",
  "mid-stream",
  "stopped",
  "stop-failed",
  "failed",
  "long",
  "empty",
  "empty-custom",
  "archived",
  "archived-empty",
  "custom",
  "long-name",
  "cards",
  "text-cards",
  "started",
  "start-failed",
  "drafts",
  "confirming",
  "resolved",
  "expired",
  "events",
  "waiting",
  "waiting-resolved",
  "images",
  "images-uploading",
  "images-error",
  "images-edit",
] as const;
export type ThreadState = (typeof THREAD_STATES)[number];

export type ThreadFixture = {
  page: BotThreadPage;
  /** What arrives when the fixture's "Deliver the reply" is pressed. */
  arrival: BotThreadPage | null;
  /** This tab's Stop requests, by turn id. */
  stops?: Record<string, { phase: "failed"; error: "network" }>;
  /** This tab's card states, by card message id. */
  cards?: Record<string, BotCardLocalState>;
  /** Sessions this tab started from new-session cards, by card message id. */
  createdSessions?: Record<string, string>;
  /** The member's edits of cards' drafted text, by card message id. */
  cardEdits?: Record<string, string>;
  /** The composer's text and images to start with. */
  draft?: string;
  imageDrafts?: BotImageDraft[];
  /** A refused-files message under the composer. */
  imageError?: string;
  /** Actions applied before the first render, through the thread's reducer (a reply mid-stream). */
  initialActions?: BotThreadAction[];
  /** Actions played over time after the page opens, each `afterMs` after the one before. */
  script?: { afterMs: number; action: BotThreadAction }[];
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

/** The longest name a bot may have and a job of several lines, for the header's truncation. */
const longNamed: BotSummary = {
  ...release,
  name: "Release, deploy and incident watcher for the payments and billing platform teams",
  job: "Watches every release session for the payments and billing platform, flags blockers before the deploy window,\nand drafts a short summary for the incident channel when a run fails twice in a row.",
  look: "dot",
  color: "teal",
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
    raw: add,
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
      failed?: "not_found" | "invalid_state",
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
    /** A card as `propose_bot_session_action` writes it; open for a day from `minutesAgo`. */
    card: (
      minutesAgo: number,
      turn: string,
      action: BotSessionCardAction,
      sentence: string,
      session: FixtureSession,
      expected: Record<string, Json>,
      input?: Record<string, string>,
      /** Minutes ago the card expired; by default a day after it was proposed. */
      expiredMinutesAgo?: number,
    ) =>
      add(minutesAgo, turn, {
        author: "bot",
        kind: "card",
        body_md: sentence,
        payload: {
          card: "session_action",
          version: 1,
          action,
          step: step++,
          request_id: `00000000-0000-4000-b100-${pad(sequence + 1)}`,
          resolution_request_id: `00000000-0000-4000-b200-${pad(sequence + 1)}`,
          expires_at: at(expiredMinutesAgo ?? minutesAgo - 24 * 60),
          session: {
            ...sessionReference(session),
            workspace_id: WORKSPACE_ID,
            factory_id: "00000000-0000-4000-8000-0000000000fa",
          },
          expected,
          ...(input ? { input } : {}),
        },
      }),
    /** A new-session card as `propose_bot_session_action` writes it. */
    newSessionCard: (
      minutesAgo: number,
      turn: string,
      input: { title: string | null; prompt: string },
    ) =>
      add(minutesAgo, turn, {
        author: "bot",
        kind: "card",
        body_md: `Start a new session in Platform: “${input.title ?? "Untitled"}”.`,
        payload: {
          card: "new_session",
          version: 1,
          action: "create_session",
          step: step++,
          request_id: `00000000-0000-4000-b100-${pad(sequence + 1)}`,
          resolution_request_id: `00000000-0000-4000-b200-${pad(sequence + 1)}`,
          expires_at: at(minutesAgo - 24 * 60),
          workspace: { id: WORKSPACE_ID, slug: "acme" },
          factory: {
            id: "00000000-0000-4000-b400-000000000001",
            slug: "platform",
            name: "Platform",
            is_default: false,
          },
          expected: { scope: "factory", definition_digest: "5f".repeat(32) },
          input,
        },
      }),
    /** The notice `start_bot_session` writes: the session the bot started. */
    sessionStarted: (minutesAgo: number, turn: string, input: { title: string; prompt: string }) =>
      add(minutesAgo, turn, {
        author: "system",
        kind: "notice",
        body_md: `Started session #151 "${input.title}" in Platform.`,
        payload: {
          code: "session_started",
          step: step++,
          session: {
            id: "00000000-0000-4000-b500-000000000151",
            number: 151,
            title: input.title,
            path: "/w/acme/sessions/151",
          },
          factory: { slug: "platform", name: "Platform" },
          input,
        },
      }),
    /** The notice `resolve_bot_card` appends: it settles its card and is no row of its own. */
    resolved: (
      minutesAgo: number,
      card: BotThreadMessage,
      outcome: BotCardOutcome,
      resultCode: string | null = null,
      /** The member's edit, when that is what was sent instead of the draft. */
      sentText: string | null = null,
    ) =>
      add(minutesAgo, null, {
        author: "system",
        kind: "notice",
        body_md: "Resolved.",
        payload: {
          code: "card_resolved",
          card_message_id: card.id,
          outcome,
          result_code: resultCode,
          ...(sentText === null ? {} : { sent_text: sentText }),
        },
      }),
    /** A session-event notice as `internal.deliver_bot_session_event` writes it. */
    event: (
      minutesAgo: number,
      event: "review_ready" | "clarification_asked" | "run_failed" | "session_done",
      sentence: string,
      session: FixtureSession,
      extra: Record<string, Json> = {},
    ) =>
      add(minutesAgo, null, {
        author: "system",
        kind: "notice",
        body_md: sentence,
        payload: {
          code: "session_event",
          event,
          session: sessionReference(session),
          ...extra,
        },
      }),
    /** A brief the runner wrote for a session-event notice. */
    brief: (
      minutesAgo: number,
      turn: string,
      notice: BotThreadMessage,
      event: "review_ready" | "run_failed",
      session: FixtureSession,
      markdown: string,
    ) =>
      add(minutesAgo, turn, {
        author: "bot",
        kind: "message",
        body_md: markdown,
        payload: {
          final: true,
          model: "openrouter/auto",
          step: step++,
          brief: {
            notice_message_id: notice.id,
            event,
            session: sessionReference(session),
          },
        },
      }),
  };
}

type FixtureSession = { number: number; title: string };
const WORKSPACE_ID = "00000000-0000-4000-8000-0000000000aa";
const sessionId = (number: number) => `00000000-0000-4000-b300-${pad(number)}`;
/** A session as cards, notices and briefs name it. */
export const sessionReference = ({ number, title }: { number: number; title: string }) => ({
  id: sessionId(number),
  number,
  title,
  path: `/w/acme/sessions/${number}`,
});

const artifactId = (number: number, version: number) =>
  `00000000-0000-4000-8000-${pad(7000 + number * 10 + version)}`;
const clarificationId = (number: number) => `00000000-0000-4000-8000-${pad(6000 + number)}`;

const CHECKOUT = { number: 142, title: "Fix flaky checkout test" };
const FORMS = { number: 111, title: "Validate signup forms" };
const EXPORTS = { number: 112, title: "Speed up report exports" };
const ALERTS = { number: 113, title: "Quiet duplicate alerts" };
const CSV = { number: 139, title: "Add CSV export" };
const BILLING = { number: 131, title: "Migrate billing webhooks" };
const ONBOARDING = { number: 150, title: "Ship the new onboarding" };
const SEARCH = { number: 120, title: "Spike: search indexing" };
const IMPORTER = { number: 128, title: "Rewrite the importer" };
const NIGHTLY = { number: 147, title: "Speed up nightly sync" };

export const PLAN_REVIEW = {
  stage_id: "00000000-0000-4000-8000-0000000000b1",
  stage_slug: "plan",
  stage_name: "Plan",
  artifact_id: "00000000-0000-4000-8000-0000000000b2",
  artifact_version: 2,
  review_revision: 4,
};
const SPEC_QUESTION = {
  stage_id: "00000000-0000-4000-8000-0000000000b6",
  stage_slug: "spec",
  stage_name: "Specification",
  artifact_id: "00000000-0000-4000-8000-0000000000b7",
  artifact_version: 1,
  review_revision: 2,
  clarification_id: "00000000-0000-4000-8000-0000000000b8",
  question: "Should the CSV columns follow the report order, or be alphabetical?",
};
export const FAILED_BUILD = {
  run_id: "00000000-0000-4000-8000-0000000000b3",
  run_status: "error",
  stage_slug: "build",
  stage_name: "Build",
};
export const RUNNING_BUILD = {
  run_id: "00000000-0000-4000-8000-0000000000b4",
  cancel_via: "session",
  stage_slug: "build",
  stage_name: "Build",
};
const FEEDBACK = `The 8-second timeout is tight for the payment gateway in staging.

- Make the timeout configurable, defaulting to 15 seconds.
- Keep the new test, and add one for a slow but successful response.`;
const ANSWER_TEXT =
  "Use the report order, so the export matches what people see on screen. Put the session number first.";
const PROMPT = `Add a CSV export to the weekly report.

- One row per session, columns in the order the report shows them.
- Add a download button next to “Share”.`;

/** A long but sendable draft: the box stops growing and scrolls inside. */
const LONG_FEEDBACK = [
  "The plan covers the happy path, but the rollout needs more care.",
  ...Array.from(
    { length: 14 },
    (_, index) =>
      `${index + 1}. Step ${index + 1} of the migration should be its own commit, with a test that proves the old and new handlers agree on the same webhook.`,
  ),
  "Everything else looks right to me.",
].join("\n");
/** The member's edit of the answer: changed, still sendable. */
const EDITED_ANSWER =
  "Use the report order, so the export matches what people see on screen. Put the session number first, then the title.";
/** The member's edit of the prompt: past the 6,000-character limit. */
const OVER_LIMIT_PROMPT = `${PROMPT}\n\n${"Keep the export streaming so a large workspace never times out. ".repeat(95).trim()}`;
/** What the member sent instead of the bot's feedback. */
const SENT_FEEDBACK = `${FEEDBACK}\n- Name the setting PAYMENT_GATEWAY_TIMEOUT_MS.`;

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

const STREAM_ATTEMPT = "00000000-0000-4000-8000-00000000a771";

const STREAM_PREAMBLE = "Let me look at the runs of #139 before I answer.";

const STREAM_ANSWER = `The Build run of **#139** hit the 30-minute limit while the importer replayed 2.1 million rows.

- It cost **$0.84** in model calls, about *twice* a normal run.
- The slow step was \`replay_rows\`, which reads the whole file at once.

Splitting the replay into batches would keep it under the limit.`;

/** Text in the pieces a reply stream sends it: a few words at a time, offsets joining. */
function streamDeltas(turn: string, step: number, text: string, words = 4): BotThreadAction[] {
  const parts = text.split(/(?<=\s)/u);
  const actions: BotThreadAction[] = [];
  let offset = 0;
  for (let index = 0; index < parts.length; index += words) {
    const piece = parts.slice(index, index + words).join("");
    actions.push({
      type: "reply-delta",
      delta: { turnId: turn, attemptId: STREAM_ATTEMPT, step, offset, text: piece },
    });
    offset += piece.length;
  }
  return actions;
}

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

/** A stand-in screenshot: the thread shows previews, as this tab's own uploads do. */
function fixtureScreenshot(title: string, accent: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#f4f4f5"/><rect width="320" height="28" fill="${accent}"/><circle cx="14" cy="14" r="5" fill="#fff" opacity=".7"/><rect x="20" y="48" width="180" height="12" rx="3" fill="#d4d4d8"/><rect x="20" y="70" width="260" height="10" rx="3" fill="#e4e4e7"/><rect x="20" y="88" width="230" height="10" rx="3" fill="#e4e4e7"/><rect x="20" y="120" width="120" height="36" rx="6" fill="${accent}"/><text x="30" y="143" font-family="sans-serif" font-size="13" fill="#fff">${title}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const fixtureImage = (n: number, fileName: string, accent: string) => ({
  id: `00000000-0000-4000-b000-${pad(n)}`,
  fileName,
  contentType: "image/png" as const,
  sizeBytes: 182_000 + n * 1_000,
  previewUrl: fixtureScreenshot(fileName.replace(/\.png$/u, ""), accent),
});

function imageDraft(
  n: number,
  fileName: string,
  accent: string,
  status: BotImageDraft["status"],
  error?: string,
): BotImageDraft {
  const { previewUrl, ...image } = fixtureImage(n, fileName, accent);
  return {
    clientId: `fixture-image-${String(n)}`,
    fileName,
    previewUrl,
    status,
    ...(status === "ready" ? { image } : {}),
    ...(error ? { error } : {}),
  };
}

export function threadFixture(state: ThreadState, now: number): ThreadFixture {
  const t = thread(now);
  const c = turnId(3);
  switch (state) {
    case "conversation":
    case "custom":
    case "long-name": {
      const turns = history(t);
      const bot = state === "custom" ? release : state === "long-name" ? longNamed : FIXTURE_WALLIE;
      return {
        page: page(bot, t.messages, turns),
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
        page: page(FIXTURE_WALLIE, before, [...turns, running]),
        arrival: page(FIXTURE_WALLIE, t.messages, [
          { ...running, status: "succeeded", updatedAt: t.at(0) },
        ]),
        stops: state === "stop-failed" ? { [c]: { phase: "failed", error: "network" } } : undefined,
      };
    }
    case "streaming": {
      // The whole reply as it would arrive: text before a tool call that is
      // then reset, the tool step, the answer streaming, the stored answer.
      const turns = history(t);
      t.user(1, c, "Why did #139 time out, and what did it cost?");
      const opening = [...t.messages];
      const running = turn(c, "running", t.at(1));
      const tool = t.tool(0.6, c, "list_runs", "Listed the runs of #139", { number: 139 });
      const reply = t.reply(0, c, STREAM_ANSWER);
      const later = (minutesAgo: number) => ({ ...running, updatedAt: t.at(minutesAgo) });
      const play = (afterMs: number, action: BotThreadAction) => ({ afterMs, action });
      return {
        page: page(FIXTURE_WALLIE, opening, [...turns, running]),
        arrival: null,
        script: [
          ...streamDeltas(c, 0, STREAM_PREAMBLE, 3).map((action, index) =>
            play(index ? 200 : 900, action),
          ),
          play(500, {
            type: "reply-reset",
            reset: { turnId: c, attemptId: STREAM_ATTEMPT, step: 0 },
          }),
          play(150, { type: "newer-loaded", page: page(FIXTURE_WALLIE, [tool], [later(0.6)]) }),
          ...streamDeltas(c, 2, STREAM_ANSWER).map((action, index) =>
            play(index ? 200 : 1_000, action),
          ),
          play(700, {
            type: "newer-loaded",
            page: page(FIXTURE_WALLIE, [reply], [{ ...later(0), status: "succeeded" }]),
          }),
        ],
      };
    }
    case "mid-stream": {
      // Partway through the answer, for screenshots; Deliver the reply hands over.
      const turns = history(t);
      t.user(1, c, "Why did #139 time out, and what did it cost?");
      t.tool(0.6, c, "list_runs", "Listed the runs of #139", { number: 139 });
      const before = [...t.messages];
      const running = turn(c, "running", t.at(1));
      t.reply(0, c, STREAM_ANSWER);
      const deltas = streamDeltas(c, 2, STREAM_ANSWER);
      return {
        page: page(FIXTURE_WALLIE, before, [...turns, running]),
        arrival: page(FIXTURE_WALLIE, t.messages, [
          { ...running, status: "succeeded", updatedAt: t.at(0) },
        ]),
        initialActions: deltas.slice(0, Math.ceil(deltas.length * 0.6)),
      };
    }
    case "stopped": {
      const turns = history(t);
      t.user(3, c, "Draft a summary of every session that touched billing this quarter.");
      t.tool(2.8, c, "list_sessions", "Listed sessions matching “billing”", { search: "billing" });
      return {
        page: page(FIXTURE_WALLIE, t.messages, [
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
        page: page(FIXTURE_WALLIE, t.messages, [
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
        page: page(FIXTURE_WALLIE, asked, [...turns, running]),
        arrival: page(FIXTURE_WALLIE, t.messages, [
          { ...running, status: "succeeded", updatedAt: t.at(0) },
        ]),
      };
    }
    case "cards":
    case "confirming":
    case "expired": {
      const turns = history(t);
      t.user(8, c, "Approve #142, retry #131 and stop #150.");
      t.tool(7.8, c, "get_session", "Read session #142", { number: 142 });
      t.tool(7.6, c, "list_runs", "Listed the runs of #131", { number: 131 });
      const approve = t.card(
        7.4,
        c,
        "approve",
        "Approve the Plan stage (version 2) of #142 “Fix flaky checkout test”.",
        CHECKOUT,
        PLAN_REVIEW,
        undefined,
        state === "expired" ? 1 : undefined,
      );
      const retry = t.card(
        7.3,
        c,
        "retry",
        "Retry the failed Build run of #131.",
        BILLING,
        FAILED_BUILD,
      );
      t.card(7.2, c, "cancel", "Stop the running Build work of #150.", ONBOARDING, RUNNING_BUILD);
      t.reply(7, c, "Three cards above. Nothing changes until you confirm each one.");
      const d = turnId(4);
      t.user(5, d, "And archive #131, unarchive #120.");
      t.card(4.8, d, "archive", "Archive #131 “Migrate billing webhooks”.", BILLING, {
        archived_at: null,
        run_id: null,
      });
      t.card(4.7, d, "unarchive", "Unarchive #120 “Spike: search indexing”.", SEARCH, {
        archived_at: "2026-12-18T10:00:00.123456+00:00",
      });
      t.reply(4.5, d, "Two more above.");
      return {
        page: page(FIXTURE_WALLIE, t.messages, [
          ...turns,
          turn(c, "succeeded", t.at(8)),
          turn(d, "succeeded", t.at(5)),
        ]),
        arrival: null,
        cards:
          state === "confirming"
            ? { [approve.id]: { phase: "confirming" }, [retry.id]: { phase: "dismissing" } }
            : undefined,
      };
    }
    case "text-cards": {
      const turns = history(t);
      t.user(
        6,
        c,
        "Request changes on #142's plan, answer #139: report order, and start a Platform session for the CSV export.",
      );
      t.tool(5.8, c, "read_artifact", "Read the Plan of #142", { number: 142 });
      t.card(
        5.6,
        c,
        "request_changes",
        "Request changes to the Plan stage (version 2) of #142 “Fix flaky checkout test”.",
        CHECKOUT,
        PLAN_REVIEW,
        { feedback: FEEDBACK },
      );
      t.card(
        5.5,
        c,
        "answer_clarification",
        "Answer the question on #139 “Add CSV export”.",
        CSV,
        SPEC_QUESTION,
        {
          answer: ANSWER_TEXT,
        },
      );
      t.newSessionCard(5.4, c, { title: "Weekly report CSV export", prompt: PROMPT });
      t.reply(5, c, "I drafted three cards above. Nothing is sent until you confirm each one.");
      return {
        page: page(FIXTURE_WALLIE, t.messages, [...turns, turn(c, "succeeded", t.at(6))]),
        arrival: null,
      };
    }
    case "started": {
      const turns = history(t);
      t.user(6, c, "Start a session in Platform to add a CSV export of the sessions list.");
      t.sessionStarted(5.2, c, { title: "Weekly report CSV export", prompt: PROMPT });
      t.reply(5, c, "Started [#151](/w/acme/sessions/151) in Platform.");
      return {
        page: page(FIXTURE_WALLIE, t.messages, [...turns, turn(c, "succeeded", t.at(6))]),
        arrival: null,
      };
    }
    case "start-failed": {
      const turns = history(t);
      t.user(6, c, "Start a session in Platform to add a CSV export of the sessions list.");
      t.tool(5.2, c, "start_session", "Could not start a session in platform", {}, "invalid_state");
      t.reply(5, c, "The factory is archived, so no session was started.");
      return {
        page: page(FIXTURE_WALLIE, t.messages, [...turns, turn(c, "succeeded", t.at(6))]),
        arrival: null,
      };
    }
    case "drafts": {
      const turns = history(t);
      t.user(
        9,
        c,
        "Draft feedback for #142, an answer for #139, and a session for the CSV export.",
      );
      const sent = t.card(
        8.8,
        c,
        "request_changes",
        "Request changes to the Plan stage (version 2) of #142 “Fix flaky checkout test”.",
        CHECKOUT,
        PLAN_REVIEW,
        { feedback: FEEDBACK },
      );
      t.resolved(8.5, sent, "confirmed", null, SENT_FEEDBACK);
      const d = turnId(4);
      t.user(6, d, "Draft them again for the other sessions.");
      t.card(
        5.8,
        d,
        "request_changes",
        "Request changes to the Plan stage (version 2) of #131 “Migrate billing webhooks”.",
        BILLING,
        PLAN_REVIEW,
        { feedback: FEEDBACK },
      );
      const answer = t.card(
        5.7,
        d,
        "answer_clarification",
        "Answer the question on #139 “Add CSV export”.",
        CSV,
        SPEC_QUESTION,
        { answer: ANSWER_TEXT },
      );
      const prompt = t.newSessionCard(5.6, d, {
        title: "Weekly report CSV export",
        prompt: PROMPT,
      });
      const empty = t.card(
        5.5,
        d,
        "request_changes",
        "Request changes to the Plan stage (version 2) of #150 “Ship the new onboarding”.",
        ONBOARDING,
        PLAN_REVIEW,
        { feedback: FEEDBACK },
      );
      t.card(
        5.4,
        d,
        "request_changes",
        "Request changes to the Plan stage (version 2) of #128 “Rewrite the importer”.",
        IMPORTER,
        PLAN_REVIEW,
        { feedback: LONG_FEEDBACK },
      );
      t.reply(5, d, "Five drafts above. Change any of them before you confirm.");
      return {
        page: page(FIXTURE_WALLIE, t.messages, [
          ...turns,
          turn(c, "succeeded", t.at(9)),
          turn(d, "succeeded", t.at(6)),
        ]),
        arrival: null,
        cardEdits: {
          [answer.id]: EDITED_ANSWER,
          [prompt.id]: OVER_LIMIT_PROMPT,
          [empty.id]: "",
        },
      };
    }
    case "resolved": {
      const turns = history(t);
      t.user(12, c, "Approve #142, retry #131 and stop #150.");
      const approve = t.card(
        11.8,
        c,
        "approve",
        "Approve the Plan stage (version 2) of #142.",
        CHECKOUT,
        PLAN_REVIEW,
      );
      const retry = t.card(
        11.7,
        c,
        "retry",
        "Retry the failed Build run of #131.",
        BILLING,
        FAILED_BUILD,
      );
      const cancel = t.card(
        11.6,
        c,
        "cancel",
        "Stop the running Build work of #150.",
        ONBOARDING,
        RUNNING_BUILD,
      );
      t.reply(11.5, c, "Three cards above.");
      t.resolved(11, approve, "confirmed");
      t.resolved(10.9, retry, "failed", "stale");
      t.resolved(10.8, cancel, "failed", "unconfirmed");
      const d = turnId(4);
      t.user(9, d, "Archive #131, send the feedback on #142 and start the CSV export session.");
      const archive = t.card(8.8, d, "archive", "Archive #131.", BILLING, {
        archived_at: null,
        run_id: null,
      });
      const feedback = t.card(
        8.7,
        d,
        "request_changes",
        "Request changes to the Plan stage (version 2) of #142.",
        CHECKOUT,
        PLAN_REVIEW,
        { feedback: FEEDBACK },
      );
      const start = t.newSessionCard(8.6, d, { title: "Weekly report CSV export", prompt: PROMPT });
      t.reply(8.5, d, "Three more above.");
      t.resolved(8, archive, "dismissed");
      t.resolved(7.9, feedback, "confirmed");
      t.resolved(7.8, start, "confirmed");
      const e = turnId(5);
      t.user(6, e, "Unarchive #120, and what about yesterday's card for #147?");
      const unarchive = t.card(5.8, e, "unarchive", "Unarchive #120.", SEARCH, {
        archived_at: "2026-12-18T10:00:00.123456+00:00",
      });
      t.card(
        5.7,
        e,
        "approve",
        "Approve the Plan stage (version 2) of #147.",
        NIGHTLY,
        PLAN_REVIEW,
        undefined,
        1,
      );
      // A card kind this build does not know: its sentence, no buttons.
      t.raw(5.6, e, {
        author: "bot",
        kind: "card",
        body_md: "Answer the review thread on #139 with “Columns in report order”.",
        payload: { card: "session_thread_reply", version: 2 },
      });
      t.reply(5.5, e, "One of these has expired; the other I can’t act on from here.");
      return {
        page: page(FIXTURE_WALLIE, t.messages, [
          ...turns,
          turn(c, "succeeded", t.at(12)),
          turn(d, "succeeded", t.at(9)),
          turn(e, "succeeded", t.at(6)),
        ]),
        arrival: null,
        cards: {
          [unarchive.id]: { phase: "record_failed", outcome: "confirmed", resultCode: null },
        },
        createdSessions: { [start.id]: "/w/acme/sessions/151" },
      };
    }
    case "events":
    case "waiting": {
      const turns = history(t, 60);
      const review = t.event(
        34,
        "review_ready",
        'The Plan stage (version 2) of #142 "Fix flaky checkout test" is ready for review.',
        CHECKOUT,
        { stage: { slug: "plan", name: "Plan" }, artifact: { version: 2 } },
      );
      const b = turnId(6);
      t.tool(33.8, b, "get_session", "Read session #142", { number: 142 });
      t.tool(33.6, b, "read_artifact", "Read the Plan of #142", { number: 142 });
      t.brief(
        33.4,
        b,
        review,
        "review_ready",
        CHECKOUT,
        "- Retries the payment step only when the gateway times out, and adds a test for it.\n- Version 1 retried every failure; this version fixes that.\n- Check the new 8-second timeout before you decide.\n\n**Your call:** approve the plan or request changes.",
      );
      t.event(
        30,
        "run_failed",
        'The Build run of #131 "Migrate billing webhooks" failed and will not be retried automatically.',
        BILLING,
        { reason: "run_error", stage: { slug: "build", name: "Build" } },
      );
      t.event(
        24,
        "clarification_asked",
        'The Specification stage (version 1) of #139 "Add CSV export" has a question waiting for an answer.',
        CSV,
        { stage: { slug: "spec", name: "Specification" } },
      );
      const briefTurns = [{ ...turn(b, "succeeded", t.at(34)), briefOfMessageId: review.id }];
      if (state === "events") {
        t.event(
          20,
          "run_failed",
          '#128 "Rewrite the importer" stopped: its execution budget is exhausted, so nothing is retried automatically.',
          IMPORTER,
          { reason: "budget_exhausted" },
        );
        t.event(
          15,
          "session_done",
          '#150 "Ship the new onboarding" was approved at its last stage and is done.',
          ONBOARDING,
        );
        // Answered: a later card about #147 was confirmed, so it asks nothing more.
        t.event(
          14,
          "review_ready",
          'The Build stage (version 1) of #147 "Speed up nightly sync" is ready for review.',
          NIGHTLY,
          { stage: { slug: "build", name: "Build" }, artifact: { version: 1 } },
        );
        t.user(12, c, "Approve #147.");
        const approve = t.card(
          11.8,
          c,
          "approve",
          "Approve the Build stage (version 1) of #147.",
          NIGHTLY,
          {
            ...PLAN_REVIEW,
            stage_slug: "build",
            stage_name: "Build",
            artifact_version: 1,
          },
        );
        t.reply(11.6, c, "Ready when you are.");
        t.resolved(11, approve, "confirmed");
        return {
          page: page(FIXTURE_WALLIE, t.messages, [
            ...turns,
            ...briefTurns,
            turn(c, "succeeded", t.at(12)),
          ]),
          arrival: null,
        };
      }
      t.user(
        6,
        c,
        "Approve the plan for #142, and draft an answer for #139: columns in report order.",
      );
      t.tool(5.8, c, "read_artifact", "Read the Plan of #142", { number: 142 });
      t.card(
        5.6,
        c,
        "approve",
        "Approve the Plan stage (version 2) of #142.",
        CHECKOUT,
        PLAN_REVIEW,
      );
      t.card(
        5.5,
        c,
        "answer_clarification",
        "Answer the question on #139 “Add CSV export”.",
        CSV,
        SPEC_QUESTION,
        {
          answer: ANSWER_TEXT,
        },
      );
      t.reply(5.2, c, "Both are ready below.");
      return {
        page: page(FIXTURE_WALLIE, t.messages, [
          ...turns,
          ...briefTurns,
          turn(c, "succeeded", t.at(6)),
        ]),
        arrival: null,
      };
    }
    case "waiting-resolved": {
      // Reviews and a question answered on their session pages: the thread
      // reads each session's live state and lists only what still waits.
      const turns = history(t, 60);
      const ready = (minutesAgo: number, session: FixtureSession, version: number) =>
        t.event(
          minutesAgo,
          "review_ready",
          `The Plan stage (version ${version}) of #${session.number} "${session.title}" is ready for review.`,
          session,
          {
            stage: { slug: "plan", name: "Plan" },
            artifact: { id: artifactId(session.number, version), version },
          },
        );
      ready(40, FORMS, 1);
      ready(36, EXPORTS, 1);
      ready(32, ALERTS, 2);
      t.event(
        28,
        "run_failed",
        'The Build run of #131 "Migrate billing webhooks" failed and will not be retried automatically.',
        BILLING,
        { reason: "run_error", stage: { slug: "build", name: "Build" } },
      );
      t.event(
        24,
        "clarification_asked",
        'The Specification stage (version 1) of #139 "Add CSV export" has a question waiting for an answer.',
        CSV,
        {
          stage: { slug: "spec", name: "Specification" },
          artifact: { id: artifactId(CSV.number, 1), version: 1 },
          clarification_id: clarificationId(CSV.number),
        },
      );
      return {
        page: {
          ...page(FIXTURE_WALLIE, t.messages, turns),
          sessionStates: [
            // Approved.
            {
              sessionId: sessionId(FORMS.number),
              reviewArtifactId: null,
              pendingClarificationIds: [],
            },
            // Rejected, and version 2 is under review now (its notice is still on its way).
            {
              sessionId: sessionId(EXPORTS.number),
              reviewArtifactId: artifactId(EXPORTS.number, 2),
              pendingClarificationIds: [],
            },
            // Still waiting.
            {
              sessionId: sessionId(ALERTS.number),
              reviewArtifactId: artifactId(ALERTS.number, 2),
              pendingClarificationIds: [],
            },
            // The question was answered.
            {
              sessionId: sessionId(CSV.number),
              reviewArtifactId: artifactId(CSV.number, 1),
              pendingClarificationIds: [],
            },
          ],
        },
        arrival: null,
      };
    }
    case "empty":
      return { page: page(FIXTURE_WALLIE, [], []), arrival: null };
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
    case "images":
    case "images-uploading":
    case "images-error":
    case "images-edit": {
      const turns = history(t);
      const d = turnId(5);
      const sent = t.user(
        3,
        d,
        "The deploy page shows this error after I click Promote. What does it mean?",
      );
      // Previews stand in for the owner-only image route, which needs a signed-in owner.
      Object.assign(sent, {
        images: [
          fixtureImage(1, "promote-error.png", "#dc2626"),
          fixtureImage(2, "deploy-settings.png", "#4f46e5"),
        ],
      });
      t.reply(
        2,
        d,
        "The first screenshot shows **Promote failed: environment locked**. The second shows the production environment is locked by the release freeze, so promotion is refused until the freeze ends or an admin lifts it.",
      );
      const fixture: ThreadFixture = {
        page: page(FIXTURE_WALLIE, t.messages, [...turns, turn(d, "succeeded", t.at(3))]),
        arrival: null,
      };
      if (state === "images") {
        return {
          ...fixture,
          draft: "And this one, after the freeze ended?",
          imageDrafts: [imageDraft(3, "after-freeze.png", "#059669", "ready")],
        };
      }
      if (state === "images-uploading") {
        return {
          ...fixture,
          imageDrafts: [
            imageDraft(4, "build-log.png", "#0891b2", "ready"),
            imageDraft(5, "checks-tab.png", "#7c3aed", "uploading"),
          ],
        };
      }
      if (state === "images-edit") {
        // A send with two images failed while three more wait in the composer:
        // Edit can't bring both back without going over the limit.
        const requestId = "00000000-0000-4000-c000-000000000001";
        return {
          ...fixture,
          draft: "Also these from the retry.",
          imageDrafts: [
            imageDraft(10, "retry-1.png", "#0891b2", "ready"),
            imageDraft(11, "retry-2.png", "#7c3aed", "ready"),
            imageDraft(12, "retry-3.png", "#059669", "ready"),
          ],
          initialActions: [
            {
              type: "send-started",
              requestId,
              text: "Why does the canary stall at 50%?",
              images: [
                fixtureImage(8, "canary.png", "#ea580c"),
                fixtureImage(9, "rollout.png", "#dc2626"),
              ],
            },
            { type: "send-failed", requestId, error: "network" },
          ],
        };
      }
      return {
        ...fixture,
        draft: "Is this the same problem?",
        imageDrafts: [
          imageDraft(6, "runner.png", "#ea580c", "ready"),
          imageDraft(
            7,
            "timeout.png",
            "#dc2626",
            "error",
            "The file contents do not match the selected image type. Remove it to send.",
          ),
        ],
        imageError: "notes.pdf isn’t a PNG, JPEG or WebP image.",
      };
    }
  }
}
