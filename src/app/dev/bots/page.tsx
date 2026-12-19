import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { renderConversationMarkdown } from "@/components/shared/markdown-content.server";
import { isProductionDeploy } from "@/env/deploy";
import type {
  BotSummary,
  BotThreadMessage,
  BotThreadPage,
  BotTurnView,
} from "@/features/bots/bot-thread-contracts";

import { FixtureChat } from "./fixture-chat";

const bot: BotSummary = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Wallie",
  status: "active",
};
const turnA = "00000000-0000-4000-8000-00000000000a";
const turnB = "00000000-0000-4000-8000-00000000000b";

let clock = Date.parse("2026-12-19T15:30:00.000Z");
function base(sequence: number, turnId: string | null) {
  clock += 45_000;
  return {
    id: `00000000-0000-4000-9000-${String(sequence).padStart(12, "0")}`,
    sequence,
    requestId: `00000000-0000-4000-a000-${String(sequence).padStart(12, "0")}`,
    turnId,
    createdAt: new Date(clock).toISOString(),
  };
}

const user = (sequence: number, turnId: string | null, text: string): BotThreadMessage => ({
  ...base(sequence, turnId),
  view: "user",
  text,
});
const reply = (sequence: number, turnId: string, markdown: string): BotThreadMessage => ({
  ...base(sequence, turnId),
  view: "bot",
  html: renderConversationMarkdown(markdown),
});
const tool = (
  sequence: number,
  turnId: string,
  name: string,
  status: "running" | "succeeded" | "failed",
  summary: string | null,
): BotThreadMessage => ({
  ...base(sequence, turnId),
  view: "tool_step",
  step: { tool: name, status, summary },
});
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
  tool(2, turnA, "list_sessions", "succeeded", "status: awaiting_review, owner: me"),
  tool(3, turnA, "get_session", "succeeded", "session 142"),
  tool(4, turnA, "get_session", "failed", "session 139: timed out"),
  reply(5, turnA, answer),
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
              user(6, turnB, "Why did #139 time out?"),
              tool(7, turnB, "get_run", "running", "latest run of session 139"),
            ],
            [turn(turnA, "succeeded"), turn(turnB, "running")],
          )}
        />
      </Scenario>
      <Scenario title="Failed turn and a send that did not go through">
        <FixtureChat
          page={page(
            [user(1, turnA, "Summarize what my sessions did today.")],
            [
              turn(turnA, "failed", [
                "model_error",
                "The model provider returned an error (HTTP 502). <b>Not HTML</b> — shown as text.",
              ]),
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
              {
                ...base(2, turnA),
                view: "notice",
                notice: { code: "openrouter_key_missing", missingModelKey: true },
                text: "",
              },
            ],
            [turn(turnA, "failed", ["openrouter_key_missing", "No OpenRouter API key."])],
          )}
        />
      </Scenario>
      <Scenario title="Missing OpenRouter key, member">
        <FixtureChat
          canManageWorkspace={false}
          page={page(
            [user(1, turnA, "What can you help me with?")],
            [turn(turnA, "failed", ["openrouter_key_missing", "No OpenRouter API key."])],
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
              {
                ...base(3, null),
                view: "notice",
                notice: { code: "budget_paused", missingModelKey: false },
                text: "Wallie paused because this workspace reached its monthly model budget.",
              },
              { ...base(4, null), view: "card", text: "" },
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
