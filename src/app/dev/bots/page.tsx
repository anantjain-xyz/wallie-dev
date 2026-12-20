import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { isProductionDeploy } from "@/env/deploy";
import type {
  BotSummary,
  BotThreadMessage,
  BotThreadPage,
  BotTurnView,
} from "@/features/bots/bot-thread-contracts";
import { serializeBotMessage, type BotMessageRow } from "@/features/bots/bot-thread.server";
import {
  BOT_OPENROUTER_SECRET_NAME,
  BOT_TURN_ERROR_DETAILS,
  botNoticeCode,
  type BotCardOutcome,
  type BotSessionCardAction,
  type BotTurnErrorCode,
} from "@/lib/bots/contracts";
import type { BotMemberSpend } from "@/lib/bots/spend-contracts";
import type { Json } from "@/lib/supabase/database.types";

import type { BotNotesPayload } from "@/features/bots/bot-memory-contracts";
import type { BotThreadSummaryPayload } from "@/features/bots/bot-summary-contracts";
import type { BotSettingsPayload, BotUsageWindow } from "@/features/bots/bot-settings-contracts";

import { FixtureBriefs } from "./fixture-briefs";
import { FixtureChat } from "./fixture-chat";
import { FixtureMemory } from "./fixture-memory";
import { FixtureSummary } from "./fixture-summary";
import { FixtureSettings } from "./fixture-settings";

const bot: BotSummary = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
};
const turnA = "00000000-0000-4000-8000-00000000000a";
const turnB = "00000000-0000-4000-8000-00000000000b";

const messageId = (sequence: number) =>
  `00000000-0000-4000-9000-${String(sequence).padStart(12, "0")}`;

let clock = Date.parse("2026-12-19T15:30:00.000Z");
/**
 * Fixture messages go through the same serializer as the real thread, from rows
 * shaped like the ones the turn runner (`src/lib/bots/worker.ts`) writes.
 */
function row(
  sequence: number,
  turnId: string | null,
  fields: Pick<BotMessageRow, "author" | "kind" | "body_md"> & { payload?: Json },
): BotThreadMessage {
  clock += 45_000;
  return serializeBotMessage({
    id: messageId(sequence),
    sequence,
    request_id: `00000000-0000-4000-a000-${String(sequence).padStart(12, "0")}`,
    turn_id: turnId,
    created_at: new Date(clock).toISOString(),
    payload: {},
    ...fields,
  });
}

const user = (sequence: number, turnId: string | null, text: string) =>
  row(sequence, turnId, { author: "user", kind: "message", body_md: text });
const reply = (sequence: number, turnId: string, markdown: string, step = 0) =>
  row(sequence, turnId, {
    author: "bot",
    kind: "message",
    body_md: markdown,
    payload: { final: true, model: "openrouter/auto", step },
  });
const tool = (
  sequence: number,
  turnId: string,
  name: string,
  summary: string,
  args: Record<string, string | number | boolean>,
  step: number,
  errorCode?: "invalid_arguments" | "unknown_tool" | "not_found" | "unavailable",
) =>
  row(sequence, turnId, {
    author: "bot",
    kind: "tool_step",
    body_md: summary,
    payload: {
      tool: name,
      arguments: args,
      status: errorCode ? "failed" : "succeeded",
      ...(errorCode ? { error_code: errorCode } : {}),
      step,
    },
  });
const failureNotice = (sequence: number, turnId: string, code: BotTurnErrorCode, step = 0) =>
  row(sequence, turnId, {
    author: "system",
    kind: "notice",
    body_md: BOT_TURN_ERROR_DETAILS[code],
    payload: {
      code: botNoticeCode(code),
      error_code: code,
      final: true,
      step,
      ...(botNoticeCode(code) === "openrouter_key_required"
        ? { secret_name: BOT_OPENROUTER_SECRET_NAME, settings: "workspace_integrations" }
        : {}),
      ...(botNoticeCode(code) === "bot_spend_limit"
        ? { retry_at: "2026-12-20T09:12:00.000Z", settings: "workspace_bot_spend" }
        : {}),
    },
  });
/** A memory notice as `save_bot_note`, `forget_bot_note` or `delete_bot_note` writes it. */
const memory = (
  sequence: number,
  turnId: string | null,
  change: "saved" | "forgotten",
  noteId: string,
  note: string,
  by?: "wallie" | "member",
) =>
  row(sequence, turnId, {
    author: "system",
    kind: "notice",
    body_md: change === "saved" ? `Saved to memory: ${note}` : `Forgot: ${note}`,
    payload: {
      code: change === "saved" ? "memory_saved" : "memory_forgotten",
      note_id: noteId,
      note,
      ...(by ? { by } : {}),
      ...(turnId ? { step: sequence } : {}),
    },
  });
const noteId = (n: number) => `00000000-0000-4000-c000-${String(n).padStart(12, "0")}`;
const workspaceId = "00000000-0000-4000-8000-0000000000ac";
const OPEN = "2099-01-01T00:00:00.000Z";
const EXPIRED = "2026-12-18T15:00:00.000Z";
/** A card as `propose_bot_session_action` writes it. */
const card = (
  sequence: number,
  turnId: string,
  action: BotSessionCardAction,
  sentence: string,
  session: { number: number; title: string },
  expected: Record<string, string | number | null>,
  expiresAt = OPEN,
  input?: Record<string, string>,
) =>
  row(sequence, turnId, {
    author: "bot",
    kind: "card",
    body_md: sentence,
    payload: {
      card: "session_action",
      version: 1,
      action,
      step: sequence,
      request_id: `00000000-0000-4000-b100-${String(sequence).padStart(12, "0")}`,
      resolution_request_id: `00000000-0000-4000-b200-${String(sequence).padStart(12, "0")}`,
      expires_at: expiresAt,
      session: {
        id: `00000000-0000-4000-b300-${String(session.number).padStart(12, "0")}`,
        number: session.number,
        title: session.title,
        path: `/w/acme/sessions/${session.number}`,
        workspace_id: workspaceId,
        factory_id: "00000000-0000-4000-8000-0000000000fa",
      },
      expected,
      ...(input ? { input } : {}),
    },
  });
/** A new-session card as `propose_bot_session_action` writes it. */
const newSessionCard = (
  sequence: number,
  turnId: string,
  sentence: string,
  input: { title: string | null; prompt: string },
  factory: { slug: string; name: string; digest: string | null } = {
    slug: "platform",
    name: "Platform",
    digest: "5f".repeat(32),
  },
) =>
  row(sequence, turnId, {
    author: "bot",
    kind: "card",
    body_md: sentence,
    payload: {
      card: "new_session",
      version: 1,
      action: "create_session",
      step: sequence,
      request_id: `00000000-0000-4000-b100-${String(sequence).padStart(12, "0")}`,
      resolution_request_id: `00000000-0000-4000-b200-${String(sequence).padStart(12, "0")}`,
      expires_at: OPEN,
      workspace: { id: workspaceId, slug: "acme" },
      factory: {
        id: `00000000-0000-4000-b400-${String(sequence).padStart(12, "0")}`,
        slug: factory.slug,
        name: factory.name,
        is_default: factory.digest === null,
      },
      expected: {
        scope: factory.digest === null ? "workspace_default" : "factory",
        definition_digest: factory.digest,
      },
      input,
    },
  });
/** The notice `resolve_bot_card` appends; it settles its card and is not shown as a row. */
const resolved = (
  sequence: number,
  cardSequence: number,
  outcome: BotCardOutcome,
  resultCode: string | null = null,
  /** The member's edit, when that is what was sent instead of the draft. */
  sentText: string | null = null,
) =>
  row(sequence, null, {
    author: "system",
    kind: "notice",
    body_md:
      outcome === "confirmed" ? "Confirmed." : outcome === "dismissed" ? "Dismissed." : "Failed.",
    payload: {
      code: "card_resolved",
      card_message_id: messageId(cardSequence),
      outcome,
      result_code: resultCode,
      ...(sentText === null ? {} : { sent_text: sentText }),
    },
  });
const planReview = {
  stage_id: "00000000-0000-4000-8000-0000000000b1",
  stage_slug: "plan",
  stage_name: "Plan",
  artifact_id: "00000000-0000-4000-8000-0000000000b2",
  artifact_version: 2,
  review_revision: 4,
};
const failedBuild = {
  run_id: "00000000-0000-4000-8000-0000000000b3",
  run_status: "error",
  stage_slug: "build",
  stage_name: "Build",
};
const runningBuild = {
  run_id: "00000000-0000-4000-8000-0000000000b4",
  cancel_via: "session",
  stage_slug: "build",
  stage_name: "Build",
};
const cardTurn = [
  user(1, turnA, "Approve the plan for #142, archive #131 and retry #139."),
  tool(2, turnA, "list_inbox", "Checked the inbox", {}, 0),
  card(
    3,
    turnA,
    "approve",
    "Approve the Plan stage (version 2) of #142 “Fix flaky checkout test”.",
    { number: 142, title: "Fix flaky checkout test" },
    planReview,
  ),
  card(
    4,
    turnA,
    "archive",
    "Archive #131 “Old spike on payments”. This also stops its running work.",
    { number: 131, title: "Old spike on payments" },
    { archived_at: null, run_id: "00000000-0000-4000-8000-0000000000b5" },
  ),
  card(
    5,
    turnA,
    "retry",
    "Retry the failed Build run of #139 “Add CSV export”.",
    { number: 139, title: "Add CSV export" },
    failedBuild,
  ),
  reply(6, turnA, "I’ve put three cards above. Nothing changes until you confirm each one.", 4),
];
const resolvedTurn = [
  user(1, turnA, "Clean up: approve #142, retry #139, stop #150, unarchive #120 and archive #131."),
  card(
    2,
    turnA,
    "approve",
    "Approve the Plan stage (version 2) of #142 “Fix flaky checkout test”.",
    { number: 142, title: "Fix flaky checkout test" },
    planReview,
  ),
  card(
    3,
    turnA,
    "retry",
    "Retry the failed Build run of #139 “Add CSV export”.",
    { number: 139, title: "Add CSV export" },
    failedBuild,
  ),
  card(
    4,
    turnA,
    "cancel",
    "Stop the running Build work of #150 “Migrate billing webhooks”.",
    { number: 150, title: "Migrate billing webhooks" },
    runningBuild,
    EXPIRED,
  ),
  card(
    5,
    turnA,
    "unarchive",
    "Unarchive #120 “Spike: search indexing”.",
    { number: 120, title: "Spike: search indexing" },
    { archived_at: "2026-12-18T10:00:00.123456+00:00" },
  ),
  card(
    6,
    turnA,
    "archive",
    "Archive #131 “Old spike on payments”.",
    { number: 131, title: "Old spike on payments" },
    { archived_at: null, run_id: null },
  ),
  // A card kind this build does not know: shown without buttons.
  row(7, turnA, {
    author: "bot",
    kind: "card",
    body_md: "Answer the clarification on #139 with “CSV columns in report order”.",
    payload: { card: "session_input", version: 2 },
  }),
  reply(8, turnA, "Five cards above, plus one this page can’t act on yet.", 6),
  resolved(9, 2, "confirmed"),
  resolved(10, 3, "failed", "stale"),
  resolved(11, 5, "dismissed"),
];

const specQuestion = {
  stage_id: "00000000-0000-4000-8000-0000000000b6",
  stage_slug: "spec",
  stage_name: "Specification",
  artifact_id: "00000000-0000-4000-8000-0000000000b7",
  artifact_version: 1,
  review_revision: 2,
  clarification_id: "00000000-0000-4000-8000-0000000000b8",
  question:
    "Should the CSV export use the column order of the on-screen report, or the order of the underlying table? Some customers reorder columns in the UI.",
};
const draftedFeedback = `The plan is close, but please change three things before building:

1. Split the migration into two steps: add the nullable column first, then backfill it in batches of 1,000 rows.
2. Keep the old webhook handler until every customer has moved; do not delete it in this change.
3. Add a test for a retried webhook that arrives after the new handler has already processed it.

Everything else in the plan, including the rollout order, looks right to me. ${"Keep the diff small so it is easy to review. ".repeat(16).trim()}`;
const draftedPrompt = `Add a CSV export to the weekly report.

- One row per session, columns in the order the report shows them.
- Use the replica, never the primary.
- Add a download button next to "Share".`;
const textCardTurn = [
  user(
    1,
    turnA,
    "Request changes on #150's plan: split the migration, keep the old handler, add a retry test. Answer #139: report order. And start a Platform session for the CSV export.",
  ),
  tool(2, turnA, "list_inbox", "Checked the inbox", {}, 0),
  card(
    3,
    turnA,
    "request_changes",
    "Request changes to the Plan stage (version 2) of #150 “Migrate billing webhooks”.",
    { number: 150, title: "Migrate billing webhooks" },
    planReview,
    OPEN,
    { feedback: draftedFeedback },
  ),
  card(
    4,
    turnA,
    "answer_clarification",
    "Answer the question on the Specification stage (version 1) of #139 “Add CSV export”.",
    { number: 139, title: "Add CSV export" },
    specQuestion,
    OPEN,
    {
      answer:
        "Use the column order of the on-screen report, including any reordering the customer did.",
    },
  ),
  newSessionCard(5, turnA, "Start a new session in Platform: “Weekly report CSV export”.", {
    title: "Weekly report CSV export",
    prompt: draftedPrompt,
  }),
  reply(
    6,
    turnA,
    "I drafted three cards above. Nothing has been sent yet: read each one, then confirm or dismiss it.",
    4,
  ),
];
const resolvedTextTurn = [
  user(1, turnA, "Draft the feedback, the answer and two sessions we talked about."),
  card(
    2,
    turnA,
    "request_changes",
    "Request changes to the Plan stage (version 2) of #150 “Migrate billing webhooks”.",
    { number: 150, title: "Migrate billing webhooks" },
    planReview,
    OPEN,
    { feedback: "Split the migration into two steps and keep the old handler." },
  ),
  card(
    3,
    turnA,
    "answer_clarification",
    "Answer the question on the Specification stage (version 1) of #139 “Add CSV export”.",
    { number: 139, title: "Add CSV export" },
    specQuestion,
    OPEN,
    { answer: "Report order." },
  ),
  newSessionCard(4, turnA, "Start a new session in Platform: “Weekly report CSV export”.", {
    title: "Weekly report CSV export",
    prompt: draftedPrompt,
  }),
  newSessionCard(
    5,
    turnA,
    "Start a new session in Default factory.",
    { title: null, prompt: "Fix the flaky checkout test on Safari." },
    { slug: "default", name: "Default factory", digest: null },
  ),
  newSessionCard(6, turnA, "Start a new session in Platform: “Rotate the API keys”.", {
    title: "Rotate the API keys",
    prompt: "Rotate the payment API keys and update the vault entries.",
  }),
  reply(7, turnA, "Five cards above.", 5),
  resolved(
    8,
    2,
    "confirmed",
    null,
    "Split the migration into two steps, keep the old handler, and add a retry test.",
  ),
  resolved(9, 3, "failed", "stale"),
  resolved(10, 4, "confirmed"),
  resolved(11, 5, "dismissed"),
  resolved(12, 6, "failed", "session_options_changed"),
];

const failedTurn = (id: string, code: BotTurnErrorCode) =>
  turn(id, "failed", [code, BOT_TURN_ERROR_DETAILS[code]]);
const turn = (
  id: string,
  status: BotTurnView["status"],
  error?: [string, string],
): BotTurnView => ({
  id,
  status,
  errorCode: error?.[0] ?? null,
  errorDetail: error?.[1] ?? null,
  queuedAt: "2026-12-19T15:58:00.000Z",
  retryOfTurnId: null,
  updatedAt: "2026-12-19T15:59:00.000Z",
});
const page = (
  messages: BotThreadMessage[],
  turns: BotTurnView[] = [],
  overrides: Partial<BotThreadPage> = {},
): BotThreadPage => ({
  bot,
  messages,
  turns,
  hasOlder: false,
  hasMoreNewer: false,
  ...overrides,
});

const answer = `Two sessions need you right now:

1. **#142 Fix flaky checkout test** is waiting for your review of the *build* stage.
2. **#139 Add CSV export** asked a clarifying question about the column order.

Everything else is running normally. The [session list](https://wallie.dev/w/acme/sessions) has the details, and \`#137\` finished an hour ago.`;

const conversation = [
  user(1, turnA, "Which of my sessions are waiting on me?"),
  tool(2, turnA, "list_inbox", "Checked the inbox", {}, 0),
  tool(
    3,
    turnA,
    "read_artifact",
    "Read the build artifact of #142",
    { number: 142, stage: "build" },
    1,
  ),
  tool(4, turnA, "get_session", "Read session #1390", { number: 1390 }, 2, "not_found"),
  reply(5, turnA, answer, 3),
];

/** A session-event notice as `internal.deliver_bot_session_event` writes it. */
const sessionEvent = (
  sequence: number,
  event: "review_ready" | "clarification_asked" | "run_failed" | "session_done",
  sentence: string,
  session: { number: number; title: string },
  extra: Record<string, Json> = {},
) =>
  row(sequence, null, {
    author: "system",
    kind: "notice",
    body_md: sentence,
    payload: {
      code: "session_event",
      event,
      session: {
        id: `00000000-0000-4000-b300-${String(session.number).padStart(12, "0")}`,
        number: session.number,
        title: session.title,
        path: `/w/acme/sessions/${session.number}`,
      },
      ...extra,
    },
  });
const checkoutSession = { number: 142, title: "Fix flaky checkout test" };
const sessionEvents = [
  user(1, turnA, "Which of my sessions are waiting on me?"),
  reply(2, turnA, "Nothing is waiting on you right now. I'll post here when that changes."),
  sessionEvent(
    3,
    "review_ready",
    'The Plan stage (version 2) of #142 "Fix flaky checkout test" is ready for review.',
    checkoutSession,
    { stage: { slug: "plan", name: "Plan" }, artifact: { version: 2 } },
  ),
  sessionEvent(
    4,
    "clarification_asked",
    'The Plan stage (version 1) of #139 "Reorder the export columns" has a question waiting for an answer.',
    { number: 139, title: "Reorder the export columns" },
    { stage: { slug: "plan", name: "Plan" } },
  ),
  sessionEvent(
    5,
    "run_failed",
    'The Build run of #131 "Migrate billing webhooks" failed and will not be retried automatically.',
    { number: 131, title: "Migrate billing webhooks" },
    { reason: "run_error", stage: { slug: "build", name: "Build" } },
  ),
  sessionEvent(
    6,
    "run_failed",
    '#128 "Rewrite the importer" stopped: its execution budget is exhausted, so nothing is retried automatically.',
    { number: 128, title: "Rewrite the importer" },
    { reason: "budget_exhausted" },
  ),
  sessionEvent(
    7,
    "session_done",
    '#142 "Fix flaky checkout test" was approved at its last stage and is done.',
    checkoutSession,
  ),
  // A notice from a newer build this page cannot read shows its sentence only.
  row(8, null, {
    author: "system",
    kind: "notice",
    body_md: '#150 "Ship the new onboarding" was paused by a workspace admin.',
    payload: { code: "session_event", event: "session_paused", session: { number: 150 } },
  }),
];

/** A brief as the runner writes it on a session-event turn: its notice, then the brief. */
const briefTurnA = "00000000-0000-4000-8000-0000000000ba";
const briefTurnB = "00000000-0000-4000-8000-0000000000bb";
const briefTurn = (id: string, status: BotTurnView["status"], notice: number) => ({
  ...turn(id, status),
  briefOfMessageId: messageId(notice),
});
const brief = (
  sequence: number,
  turnId: string,
  event: "review_ready" | "run_failed",
  session: { number: number; title: string },
  markdown: string,
  step = 0,
) =>
  row(sequence, turnId, {
    author: "bot",
    kind: "message",
    body_md: markdown,
    payload: {
      final: true,
      model: "openrouter/auto",
      step,
      brief: {
        notice_message_id: messageId(sequence - 1 - step),
        event,
        session: {
          id: `00000000-0000-4000-b300-${String(session.number).padStart(12, "0")}`,
          number: session.number,
          title: session.title,
          path: `/w/acme/sessions/${session.number}`,
        },
      },
    },
  });
const billingSession = { number: 131, title: "Migrate billing webhooks" };
const briefThread = [
  sessionEvent(
    1,
    "review_ready",
    'The Plan stage (version 2) of #142 "Fix flaky checkout test" is ready for review.',
    checkoutSession,
    { stage: { slug: "plan", name: "Plan" }, artifact: { version: 2 } },
  ),
  tool(2, briefTurnA, "get_session", "Read session #142", { number: 142 }, 0),
  tool(3, briefTurnA, "read_artifact", "Read the Plan artifact of #142", { number: 142 }, 1),
  brief(
    4,
    briefTurnA,
    "review_ready",
    checkoutSession,
    `[#142 Fix flaky checkout test](/w/acme/sessions/142) has a Plan ready (version 2).

- It retries the payment step only when the gateway times out, and adds a test for it.
- Version 1 was rejected for retrying every failure; this version addresses that.
- Check the new timeout of 8 seconds before you decide.

**Your call:** approve the Plan or request changes on the session page.`,
    2,
  ),
  sessionEvent(
    5,
    "run_failed",
    'The Build run of #131 "Migrate billing webhooks" failed and will not be retried automatically.',
    billingSession,
    { reason: "run_error", stage: { slug: "build", name: "Build" } },
  ),
];

const longUrl = `https://example.com/${"very-long-path-segment-".repeat(12)}end`;
const longMarkdown = `Here is the full log line you asked about:

\`\`\`
${"ERROR checkout.spec.ts:42 expected element to be visible but it was detached from the DOM ".repeat(4)}
\`\`\`

| Session | Stage | Status | Waiting since | Notes |
| --- | --- | --- | --- | --- |
| #142 | build | awaiting review | 2 hours | The reviewer asked for a smaller diff before approving the change |
| #139 | plan | clarification | 35 minutes | Column order question |

Every session that changed today:

${Array.from({ length: 11 }, (_, index) => `${index + 1}. [#${140 - index}](/w/acme/sessions/${140 - index}) moved to review.`).join("\n")}

Link without breaks: ${longUrl}`;

const turnC = "00000000-0000-4000-8000-00000000000c";
const failedOnce = [
  user(1, turnA, "Summarize what my sessions did today."),
  failureNotice(2, turnA, "provider_unavailable"),
];

const usageWindow = (
  window: BotUsageWindow["window"],
  since: string,
  fields: Partial<BotUsageWindow> = {},
): BotUsageWindow => ({
  window,
  since,
  turns: { finished: 0, succeeded: 0, failed: 0, canceled: 0 },
  modelCalls: 0,
  inputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
  outputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
  costUsd: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
  ...fields,
});
const recordedUsage: BotSettingsPayload["usage"] = {
  asOf: "2026-12-19T16:00:00.000Z",
  windows: [
    usageWindow("24h", "2026-12-18T16:00:00.000Z", {
      turns: { finished: 4, succeeded: 3, failed: 1, canceled: 0 },
      modelCalls: 9,
      inputTokens: { sum: 18_420, recordedCalls: 8, notRecordedCalls: 1 },
      outputTokens: { sum: 1_312, recordedCalls: 8, notRecordedCalls: 1 },
      costUsd: { sum: 0.0071, recordedCalls: 8, notRecordedCalls: 1 },
    }),
    usageWindow("7d", "2026-12-12T16:00:00.000Z", {
      turns: { finished: 27, succeeded: 24, failed: 2, canceled: 1 },
      modelCalls: 61,
      inputTokens: { sum: 412_903, recordedCalls: 58, notRecordedCalls: 3 },
      outputTokens: { sum: 20_114, recordedCalls: 58, notRecordedCalls: 3 },
      costUsd: { sum: 0.1834, recordedCalls: 58, notRecordedCalls: 3 },
    }),
    usageWindow("30d", "2026-11-19T16:00:00.000Z", {
      turns: { finished: 96, succeeded: 90, failed: 4, canceled: 2 },
      modelCalls: 214,
      inputTokens: { sum: 1_604_250, recordedCalls: 208, notRecordedCalls: 6 },
      outputTokens: { sum: 81_377, recordedCalls: 208, notRecordedCalls: 6 },
      costUsd: { sum: 1.27, recordedCalls: 208, notRecordedCalls: 6 },
    }),
  ],
  activeTurns: 1,
  latestAnswer: { at: "2026-12-19T15:58:00.000Z", model: "openrouter/auto" },
};
/** Replies that finished without the provider reporting usage (and one stopped). */
const unrecordedUsage: BotSettingsPayload["usage"] = {
  asOf: "2026-12-19T16:00:00.000Z",
  windows: [
    usageWindow("24h", "2026-12-18T16:00:00.000Z"),
    usageWindow("7d", "2026-12-12T16:00:00.000Z", {
      turns: { finished: 2, succeeded: 1, failed: 0, canceled: 1 },
      modelCalls: 2,
      inputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 2 },
      outputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 2 },
      costUsd: { sum: null, recordedCalls: 0, notRecordedCalls: 2 },
    }),
    usageWindow("30d", "2026-11-19T16:00:00.000Z", {
      turns: { finished: 2, succeeded: 1, failed: 0, canceled: 1 },
      modelCalls: 2,
      inputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 2 },
      outputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 2 },
      costUsd: { sum: null, recordedCalls: 0, notRecordedCalls: 2 },
    }),
  ],
  activeTurns: 0,
  latestAnswer: { at: "2026-12-14T11:00:00.000Z", model: null },
};
const spendAxis = (sum: number | null, recordedCalls: number, notRecordedCalls = 0) => ({
  sum,
  recordedCalls,
  notRecordedCalls,
});
/** The owner's last 24 hours across all their bots, against the workspace's limits. */
const memberSpend = (
  cost: number | null,
  calls: number,
  limitUsd: number | null,
  fields: Partial<BotMemberSpend> = {},
): BotMemberSpend => ({
  asOf: "2026-12-19T16:00:00.000Z",
  since: "2026-12-18T16:00:00.000Z",
  limits: { dailyLimitUsd: limitUsd, dailyModelCalls: 2_000, defaultDailyModelCalls: 2_000 },
  bots: 2,
  modelCalls: calls,
  inputTokens: spendAxis(calls * 2_100, calls),
  outputTokens: spendAxis(calls * 150, calls),
  costUsd: spendAxis(cost, cost === null ? 0 : calls, cost === null ? calls : 0),
  spendLimitReached: false,
  callLimitReached: false,
  spendRetryAt: null,
  callsRetryAt: null,
  ...fields,
});
const spendUnder = memberSpend(0.84, 9, 5);
const spendNear = memberSpend(4.31, 96, 5, { costUsd: spendAxis(4.31, 94, 2) });
const spendOver = memberSpend(5.02, 118, 5, {
  spendLimitReached: true,
  spendRetryAt: "2026-12-20T09:12:00.000Z",
});
const spendNoLimit = memberSpend(0.84, 9, null);
const callsOver = memberSpend(null, 2_000, null, {
  callLimitReached: true,
  callsRetryAt: "2026-12-20T11:40:00.000Z",
});
const settings = (
  instructions: string,
  usage = recordedUsage,
  spend: BotMemberSpend = spendUnder,
): BotSettingsPayload => ({
  instructions,
  instructionsRevision: 3,
  usage,
  spend,
});
const filledInstructions = `Answer in short bullet points.
Lead with anything that is failing or waiting on me.
Use plain words; skip pleasantries.`;

/** A thread summary as `GET /api/bots/:id/summary` answers it. */
const threadSummary: BotThreadSummaryPayload = {
  summary: {
    text: [
      "- The member reviews the payments factory each morning and wants short answers.",
      "- Asked why #142 Fix flaky checkout test failed; the latest run timed out in the build stage.",
      "- Proposed archiving #97; the member dismissed the card.",
      "- Open question: whether #150 should wait for the new billing API.",
    ].join("\n"),
    coversThroughSequence: 48,
    coversThroughAt: "2026-12-17T15:42:00.000Z",
    writtenAt: "2026-12-19T09:05:00.000Z",
  },
};

const memoryThread = [
  user(1, turnA, "Remember that I review sessions in the morning, so keep summaries short."),
  memory(2, turnA, "saved", noteId(1), "Reviews sessions in the morning; wants short summaries."),
  reply(3, turnA, "Saved: you review sessions in the morning and want short summaries.", 3),
  user(4, turnB, "Note that #142 is my top priority. Actually, forget the morning thing."),
  memory(5, turnB, "saved", noteId(2), "#142 is the member's top priority."),
  memory(
    6,
    turnB,
    "forgotten",
    noteId(1),
    "Reviews sessions in the morning; wants short summaries.",
    "wallie",
  ),
  reply(7, turnB, "Saved that #142 is your top priority, and forgot the morning note.", 7),
  memory(8, null, "forgotten", noteId(2), "#142 is the member's top priority.", "member"),
  user(9, turnC, "Remember that I prefer **bold** <b>tags</b> as plain text"),
  memory(10, turnC, "saved", noteId(3), "Prefers **bold** <b>tags</b> as plain text."),
];
const memoryStates = [
  memory(1, turnA, "saved", noteId(4), "Works on billing and checkout."),
  memory(2, turnA, "saved", noteId(5), "Wants answers as bullet points."),
  memory(3, turnA, "saved", noteId(6), "Calls the staging factory “blue”."),
];
const savedNotes = (count: number): BotNotesPayload => ({
  notes: Array.from({ length: count }, (_, index) => ({
    id: noteId(100 + index),
    text:
      [
        "Wants answers as bullet points.",
        "Works on billing and checkout.",
        "Reviews sessions in the morning; wants short summaries.",
        "#142 is the member's top priority.",
        "Calls the staging factory “blue”, and the production one “green”, so read those names as factories.",
      ][index % 5] ?? "",
    savedAt: new Date(Date.parse("2026-12-19T15:00:00.000Z") - index * 7_200_000).toISOString(),
  })),
  limit: 30,
});

function Scenario({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <h2 className="type-section-title">{title}</h2>
      <div className="h-[36rem] rounded-content border border-border bg-sheet px-4">{children}</div>
    </section>
  );
}

function SettingsScenario({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <h2 className="type-section-title">{title}</h2>
      {children}
    </section>
  );
}

export default function BotsFixturePage() {
  if (isProductionDeploy()) notFound();

  return (
    <main className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-10 px-4 py-8">
      <header className="grid gap-1">
        <h1 className="type-title">Bot chat fixtures</h1>
        <p className="text-sm text-muted">
          The Wallie tab&apos;s chat view with fixture threads. No sign-in or database. Each
          conversation state at full page size, with Stop and a reply arriving, is at{" "}
          <Link className="text-accent underline underline-offset-2" href="/dev/bots/thread">
            /dev/bots/thread
          </Link>
          .
        </p>
        <p className="text-sm text-muted">
          New bot and a bot&apos;s Details panel run live at <code>/dev/bots/create</code> (
          <code>?cap=1</code> at the cap) and <code>/dev/bots/details</code> (
          <code>?bot=default|archived</code>, <code>?tab=instructions|memory|usage</code>); their
          states one at a time are at <code>/dev/bots/management</code>,{" "}
          <code>/dev/bots/archive-confirm</code> and <code>/dev/bots/model</code>.
        </p>
      </header>
      <Scenario title="New bot">
        <FixtureChat page={page([])} />
      </Scenario>
      <Scenario title="Conversation, activity collapsed">
        <FixtureChat page={page(conversation, [turn(turnA, "succeeded")], { hasOlder: true })} />
      </Scenario>
      <Scenario title="Conversation, activity expanded">
        <FixtureChat page={page(conversation, [turn(turnA, "succeeded")])} toolStepsOpen />
      </Scenario>
      <Scenario title="Turn in progress">
        <FixtureChat
          page={page(
            [
              ...conversation,
              user(6, turnB, "Why did #139 time out, and what did it cost?"),
              tool(7, turnB, "list_runs", "Listed the runs of #139", { number: 139 }, 0),
              tool(
                8,
                turnB,
                "read_conversation",
                "Read the conversation of #139",
                { number: 139, before: 41 },
                1,
              ),
            ],
            [turn(turnA, "succeeded"), turn(turnB, "running")],
          )}
        />
      </Scenario>
      <Scenario title="Failed turn and a send that did not go through">
        <FixtureChat
          page={page(
            [
              user(1, turnA, "Summarize what my sessions did today."),
              failureNotice(2, turnA, "provider_unavailable"),
              user(3, turnB, "And yesterday?"),
            ],
            [
              failedTurn(turnA, "provider_unavailable"),
              // `message_conflict` posts no notice, so the turn row explains it.
              failedTurn(turnB, "message_conflict"),
            ],
          )}
          pending={[
            {
              requestId: "00000000-0000-4000-b000-000000000001",
              text: "Try again please",
              status: "failed",
              error: "network",
            },
          ]}
        />
      </Scenario>
      <Scenario title="Try again offered">
        <FixtureChat page={page(failedOnce, [failedTurn(turnA, "provider_unavailable")])} />
      </Scenario>
      <Scenario title="Try again pending">
        <FixtureChat
          page={page(failedOnce, [failedTurn(turnA, "provider_unavailable")])}
          retries={{
            [turnA]: { phase: "pending", requestId: "00000000-0000-4000-c000-000000000001" },
          }}
        />
      </Scenario>
      <Scenario title="Try again did not go through">
        <FixtureChat
          page={page(failedOnce, [failedTurn(turnA, "provider_unavailable")])}
          retries={{
            [turnA]: {
              phase: "failed",
              requestId: "00000000-0000-4000-c000-000000000001",
              error: "network",
            },
          }}
        />
      </Scenario>
      <Scenario title="Try again refused">
        <FixtureChat
          page={page(failedOnce, [failedTurn(turnA, "provider_unavailable")])}
          retries={{
            [turnA]: {
              phase: "failed",
              requestId: "00000000-0000-4000-c000-000000000001",
              error: "turn_active",
            },
          }}
        />
      </Scenario>
      <Scenario title="Tried again: the retry is answering">
        <FixtureChat
          page={page(failedOnce, [
            failedTurn(turnA, "provider_unavailable"),
            { ...turn(turnC, "running"), retryOfTurnId: turnA },
          ])}
        />
      </Scenario>
      <Scenario title="Tried again and answered">
        <FixtureChat
          page={page(
            [
              ...failedOnce,
              reply(3, turnC, "Three sessions moved today: **#139** is waiting for your review."),
            ],
            [
              failedTurn(turnA, "provider_unavailable"),
              { ...turn(turnC, "succeeded"), retryOfTurnId: turnA },
            ],
          )}
        />
      </Scenario>
      <Scenario title="Failure that Try again can't fix">
        <FixtureChat
          page={page(
            [user(1, turnA, "Status?"), failureNotice(2, turnA, "openrouter_key_rejected")],
            [failedTurn(turnA, "openrouter_key_rejected")],
          )}
        />
      </Scenario>
      <Scenario title="Missing OpenRouter key, workspace owner">
        <FixtureChat
          page={page(
            [
              user(1, turnA, "What can you help me with?"),
              failureNotice(2, turnA, "openrouter_key_missing"),
            ],
            [failedTurn(turnA, "openrouter_key_missing")],
          )}
        />
      </Scenario>
      <Scenario title="Rejected OpenRouter key, member">
        <FixtureChat
          canManageWorkspace={false}
          page={page(
            [
              user(1, turnA, "What can you help me with?"),
              failureNotice(2, turnA, "openrouter_key_rejected"),
            ],
            [failedTurn(turnA, "openrouter_key_rejected")],
          )}
        />
      </Scenario>
      <Scenario title="OpenRouter account out of credit, workspace owner">
        <FixtureChat
          page={page(
            [
              user(1, turnA, "Which of my sessions are waiting on me?"),
              tool(2, turnA, "list_inbox", "Checked the inbox", {}, 0),
              failureNotice(3, turnA, "openrouter_payment_required", 1),
            ],
            [failedTurn(turnA, "openrouter_payment_required")],
          )}
        />
      </Scenario>
      <Scenario title="OpenRouter account out of credit, member">
        <FixtureChat
          canManageWorkspace={false}
          page={page(
            [
              user(1, turnA, "Which of my sessions are waiting on me?"),
              failureNotice(2, turnA, "openrouter_payment_required"),
            ],
            [failedTurn(turnA, "openrouter_payment_required")],
          )}
        />
      </Scenario>
      <Scenario title="Spending limit reached, workspace owner">
        <FixtureChat
          page={page(
            [
              user(1, turnA, "Which of my sessions are waiting on me?"),
              failureNotice(2, turnA, "bot_spend_limit_reached"),
            ],
            [failedTurn(turnA, "bot_spend_limit_reached")],
          )}
        />
      </Scenario>
      <Scenario title="Spending limit reached, member">
        <FixtureChat
          canManageWorkspace={false}
          page={page(
            [
              user(1, turnA, "Which of my sessions are waiting on me?"),
              tool(2, turnA, "list_inbox", "Checked the inbox", {}, 0),
              failureNotice(3, turnA, "bot_spend_limit_reached", 1),
            ],
            [failedTurn(turnA, "bot_spend_limit_reached")],
          )}
        />
      </Scenario>
      <Scenario title="Model call limit reached, workspace owner">
        <FixtureChat
          page={page(
            [user(1, turnA, "Status?"), failureNotice(2, turnA, "bot_call_limit_reached")],
            [failedTurn(turnA, "bot_call_limit_reached")],
          )}
        />
      </Scenario>
      <Scenario title="Model call limit reached, member">
        <FixtureChat
          canManageWorkspace={false}
          page={page(
            [user(1, turnA, "Status?"), failureNotice(2, turnA, "bot_call_limit_reached")],
            [failedTurn(turnA, "bot_call_limit_reached")],
          )}
        />
      </Scenario>
      <Scenario title="Long content">
        <FixtureChat
          page={page(
            [
              user(
                1,
                turnA,
                `Can you check this? ${longUrl}\n\n${"A long question that keeps going. ".repeat(18)}`,
              ),
              reply(2, turnA, longMarkdown),
              // A notice and a card this build does not know: the tolerant fallbacks.
              row(3, null, {
                author: "system",
                kind: "notice",
                body_md: "Wallie paused because this workspace reached its monthly model budget.",
                payload: { code: "budget_paused" },
              }),
              row(4, null, {
                author: "bot",
                kind: "card",
                body_md: "",
                payload: { card: "future_kind" },
              }),
            ],
            [turn(turnA, "succeeded")],
          )}
        />
      </Scenario>
      <Scenario title="Action cards waiting for the member">
        <FixtureChat page={page(cardTurn, [turn(turnA, "succeeded")])} />
      </Scenario>
      <Scenario title="Action cards confirming, dismissing and saving">
        <FixtureChat
          cards={{
            [messageId(3)]: { phase: "confirming" },
            [messageId(4)]: { phase: "dismissing" },
            [messageId(5)]: { phase: "record_failed", outcome: "confirmed", resultCode: null },
          }}
          page={page(cardTurn, [turn(turnA, "succeeded")])}
        />
      </Scenario>
      <Scenario title="Action cards confirmed, failed, expired, dismissed, unknown">
        <FixtureChat
          cards={{
            [messageId(6)]: { phase: "recording", outcome: "failed", resultCode: "unconfirmed" },
          }}
          page={page(resolvedTurn, [turn(turnA, "succeeded")])}
        />
      </Scenario>
      <Scenario title="Text cards waiting for the member">
        <FixtureChat page={page(textCardTurn, [turn(turnA, "succeeded")])} />
      </Scenario>
      <Scenario title="Text cards edited: changed, empty, past the limit">
        <FixtureChat
          cardEdits={{
            [messageId(3)]: `${draftedFeedback}\n4. Name the new setting in the changelog.`,
            [messageId(4)]: "",
            [messageId(5)]: `${draftedPrompt}\n\n${"Stream the rows. ".repeat(380).trim()}`,
          }}
          page={page(textCardTurn, [turn(turnA, "succeeded")])}
        />
      </Scenario>
      <Scenario title="Text cards confirming and saving">
        <FixtureChat
          cards={{
            [messageId(3)]: { phase: "confirming" },
            [messageId(5)]: {
              phase: "record_failed",
              outcome: "confirmed",
              resultCode: null,
              sessionPath: "/w/acme/sessions/151",
            },
          }}
          createdSessions={{ [messageId(5)]: "/w/acme/sessions/151" }}
          page={page(textCardTurn, [turn(turnA, "succeeded")])}
        />
      </Scenario>
      <Scenario title="Text cards confirmed, failed, dismissed">
        <FixtureChat
          createdSessions={{ [messageId(4)]: "/w/acme/sessions/151" }}
          page={page(resolvedTextTurn, [turn(turnA, "succeeded")])}
        />
      </Scenario>
      <Scenario title="Action card on an archived bot">
        <FixtureChat
          page={{
            ...page(cardTurn.slice(0, 3), [turn(turnA, "succeeded")]),
            bot: { ...bot, status: "archived" },
          }}
        />
      </Scenario>
      <Scenario title="Session events">
        <FixtureChat page={page(sessionEvents, [turn(turnA, "succeeded")])} />
      </Scenario>
      <Scenario title="Briefs: a brief after its notice, another being written">
        <FixtureChat
          page={page(briefThread, [
            briefTurn(briefTurnA, "succeeded", 1),
            briefTurn(briefTurnB, "running", 5),
          ])}
        />
      </Scenario>
      <Scenario title="Briefs: a brief that failed shows only its notice">
        <FixtureChat
          page={page(briefThread.slice(0, 1), [
            {
              ...briefTurn(briefTurnA, "failed", 1),
              errorCode: "provider_unavailable",
              errorDetail: BOT_TURN_ERROR_DETAILS.provider_unavailable,
            },
          ])}
        />
      </Scenario>
      <Scenario title="Memory: saved and forgotten notes">
        <FixtureChat
          page={page(memoryThread, [
            turn(turnA, "succeeded"),
            turn(turnB, "succeeded"),
            turn(turnC, "succeeded"),
          ])}
        />
      </Scenario>
      <Scenario title="Memory: Forget forgetting, failed, already gone">
        <FixtureChat
          notes={{
            [noteId(4)]: { phase: "forgetting" },
            [noteId(5)]: { phase: "failed", error: "network" },
            [noteId(6)]: { phase: "gone" },
          }}
          page={page(memoryStates, [turn(turnA, "succeeded")])}
        />
      </Scenario>
      <SettingsScenario title="Memory section: loading">
        <FixtureMemory payload={null} />
      </SettingsScenario>
      <SettingsScenario title="Memory section: no notes">
        <FixtureMemory payload={savedNotes(0)} />
      </SettingsScenario>
      <SettingsScenario title="Memory section: notes, one asking to confirm">
        <FixtureMemory
          payload={savedNotes(5)}
          then={[{ type: "delete-asked", noteId: noteId(101) }]}
        />
      </SettingsScenario>
      <SettingsScenario title="Memory section: deleting, and a delete that failed">
        <FixtureMemory
          payload={savedNotes(3)}
          then={[
            { type: "delete-started", noteId: noteId(100) },
            { type: "delete-failed", noteId: noteId(101), error: "rate_limited" },
          ]}
        />
      </SettingsScenario>
      <SettingsScenario title="Memory section: full">
        <FixtureMemory payload={savedNotes(30)} />
      </SettingsScenario>
      <SettingsScenario title="Memory section: could not load">
        <FixtureMemory payload={null} then={[{ type: "load-failed", error: "network" }]} />
      </SettingsScenario>
      <SettingsScenario title="Summary section: loading">
        <FixtureSummary payload={null} />
      </SettingsScenario>
      <SettingsScenario title="Summary section: no summary yet">
        <FixtureSummary payload={{ summary: null }} />
      </SettingsScenario>
      <SettingsScenario title="Summary section: a summary">
        <FixtureSummary payload={threadSummary} />
      </SettingsScenario>
      <SettingsScenario title="Summary section: asking to clear (another bot)">
        <FixtureSummary
          botName="Research"
          payload={threadSummary}
          then={[{ type: "clear-asked" }]}
        />
      </SettingsScenario>
      <SettingsScenario title="Summary section: clearing">
        <FixtureSummary payload={threadSummary} then={[{ type: "clear-started" }]} />
      </SettingsScenario>
      <SettingsScenario title="Summary section: cleared">
        <FixtureSummary
          payload={threadSummary}
          then={[{ type: "clear-started" }, { type: "clear-succeeded" }]}
        />
      </SettingsScenario>
      <SettingsScenario title="Summary section: clear failed">
        <FixtureSummary
          payload={threadSummary}
          then={[{ type: "clear-started" }, { type: "clear-failed", error: "network" }]}
        />
      </SettingsScenario>
      <SettingsScenario title="Summary section: could not load">
        <FixtureSummary payload={null} then={[{ type: "load-failed", error: "network" }]} />
      </SettingsScenario>
      <SettingsScenario title="Briefs section: off (default)">
        <FixtureBriefs
          loaded={{
            phase: "ready",
            briefs: { enabled: false, revision: 0, lastDay: { queued: 0, cap: 20 } },
          }}
        />
      </SettingsScenario>
      <SettingsScenario title="Briefs section: on, saving">
        <FixtureBriefs
          loaded={{
            phase: "ready",
            briefs: { enabled: true, revision: 3, lastDay: { queued: 7, cap: 20 } },
          }}
          saving
        />
      </SettingsScenario>
      <SettingsScenario title="Briefs section: a change from another tab">
        <FixtureBriefs
          loaded={{
            phase: "ready",
            briefs: { enabled: true, revision: 4, lastDay: { queued: 20, cap: 20 } },
          }}
          saveError="stale"
        />
      </SettingsScenario>
      <SettingsScenario title="Briefs section: could not load">
        <FixtureBriefs loaded={{ phase: "failed", error: "network" }} />
      </SettingsScenario>
      <SettingsScenario title="Settings: loading">
        <FixtureSettings payload={null} />
      </SettingsScenario>
      <SettingsScenario title="Settings: no instructions, usage not recorded">
        <FixtureSettings payload={settings("", unrecordedUsage)} />
      </SettingsScenario>
      <SettingsScenario title="Settings: instructions and usage">
        <FixtureSettings payload={settings(filledInstructions)} />
      </SettingsScenario>
      <SettingsScenario title="Settings: spend near the limit">
        <FixtureSettings payload={settings(filledInstructions, recordedUsage, spendNear)} />
      </SettingsScenario>
      <SettingsScenario title="Settings: spend over the limit">
        <FixtureSettings payload={settings(filledInstructions, recordedUsage, spendOver)} />
      </SettingsScenario>
      <SettingsScenario title="Settings: no dollar limit set">
        <FixtureSettings payload={settings(filledInstructions, recordedUsage, spendNoLimit)} />
      </SettingsScenario>
      <SettingsScenario title="Settings: call limit reached, cost not recorded">
        <FixtureSettings payload={settings(filledInstructions, unrecordedUsage, callsOver)} />
      </SettingsScenario>
      <SettingsScenario title="Settings: edited, then saved">
        <FixtureSettings
          payload={settings(filledInstructions)}
          then={[
            { type: "edited", text: "Answer in one short sentence." },
            { type: "save-started" },
            {
              type: "save-succeeded",
              saved: { instructions: "Answer in one short sentence.", instructionsRevision: 4 },
            },
          ]}
        />
      </SettingsScenario>
      <SettingsScenario title="Settings: saving">
        <FixtureSettings
          payload={settings(filledInstructions)}
          then={[
            { type: "edited", text: "Answer in one short sentence." },
            { type: "save-started" },
          ]}
        />
      </SettingsScenario>
      <SettingsScenario title="Settings: changed in another tab">
        <FixtureSettings
          payload={settings(filledInstructions)}
          then={[
            { type: "edited", text: "Answer in one short sentence." },
            { type: "save-failed", error: "stale" },
          ]}
        />
      </SettingsScenario>
      <SettingsScenario title="Settings: over the limit">
        <FixtureSettings
          payload={settings(filledInstructions)}
          then={[{ type: "edited", text: "Keep it short. ".repeat(1_334) }]}
        />
      </SettingsScenario>
      <SettingsScenario title="Settings: archived bot">
        <FixtureSettings archived payload={settings(filledInstructions, unrecordedUsage)} />
      </SettingsScenario>
      <SettingsScenario title="Settings: could not load">
        <FixtureSettings payload={null} then={[{ type: "load-failed", error: "network" }]} />
      </SettingsScenario>
      <section aria-label="Unread counts" className="grid gap-2">
        <h2 className="type-section-title">Unread counts</h2>
        <p className="text-sm text-muted">
          Each bot&rsquo;s unread count and working pulse are in the sidebar&rsquo;s bot list:{" "}
          <Link className="text-accent underline underline-offset-2" href="/dev/bots/sidebar">
            /dev/bots/sidebar
          </Link>
          .
        </p>
      </section>
      <Scenario title="A draft over the limit">
        <FixtureChat
          initialDraft={"A draft that is far too long. ".repeat(560)}
          page={page(conversation, [turn(turnA, "succeeded")])}
        />
      </Scenario>
      <Scenario title="Archived bot">
        <FixtureChat
          page={{
            ...page(conversation, [turn(turnA, "succeeded")]),
            bot: { ...bot, status: "archived" },
          }}
        />
      </Scenario>
    </main>
  );
}
