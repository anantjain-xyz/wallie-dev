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
  type BotTurnErrorCode,
} from "@/lib/bots/contracts";
import type { Json } from "@/lib/supabase/database.types";

import { FixtureChat } from "./fixture-chat";

const bot: BotSummary = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Wallie",
  status: "active",
};
const turnA = "00000000-0000-4000-8000-00000000000a";
const turnB = "00000000-0000-4000-8000-00000000000b";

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
    id: `00000000-0000-4000-9000-${String(sequence).padStart(12, "0")}`,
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
    },
  });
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

function Scenario({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <h2 className="type-section-title">{title}</h2>
      <div className="h-[36rem] rounded-content border border-border bg-sheet px-4">{children}</div>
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
          The Wallie tab&apos;s chat view with fixture threads. No sign-in or database.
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
              row(4, null, { author: "bot", kind: "card", body_md: "" }),
            ],
            [turn(turnA, "succeeded")],
          )}
        />
      </Scenario>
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
