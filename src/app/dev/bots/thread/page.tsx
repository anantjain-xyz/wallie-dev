import Link from "next/link";
import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { FixtureChat } from "../fixture-chat";
import { THREAD_STATES, threadFixture, type ThreadState } from "../fixture-thread-states";

const LABELS: Record<ThreadState, string> = {
  conversation: "Conversation",
  working: "Reply in progress, Stop offered",
  thinking: "Thinking, no step yet",
  streaming: "Reply streaming, played",
  "mid-stream": "Reply mid-stream",
  stopped: "Stopped reply",
  "stop-failed": "Stop did not go through",
  failed: "Failed reply with Try again",
  long: "Long thread",
  empty: "Empty, Wallie",
  "empty-custom": "Empty, custom look and colour",
  archived: "Archived bot",
  "archived-empty": "Archived, no messages",
  custom: "Custom look and colour",
  "long-name": "Long name and job",
  cards: "Action cards waiting",
  "text-cards": "Text cards waiting",
  started: "Session started from the bot",
  "start-failed": "Session start failed",
  drafts: "Edited drafts",
  confirming: "Cards confirming and dismissing",
  resolved: "Resolved cards",
  expired: "Expired card",
  events: "Session events",
  waiting: "Several things waiting",
  "waiting-resolved": "Waiting, some answered elsewhere",
  images: "Images sent and attached",
  "images-uploading": "Image uploading",
  "images-error": "Image upload failed",
  "images-edit": "Failed message with images, composer full",
};

function isThreadState(value: string | undefined): value is ThreadState {
  return (THREAD_STATES as readonly string[]).includes(value ?? "");
}

/**
 * One conversation state at the real page's size, for screenshots and
 * interaction checks: `?state=working`, `?state=long`, … (see `THREAD_STATES`).
 */
export default async function BotThreadFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (isProductionDeploy()) notFound();

  const { state: requested } = await searchParams;
  const state = isThreadState(requested) ? requested : "conversation";
  // Relative to the real clock so the day lines read Today and Yesterday.
  const now = new Date().getTime();
  const fixture = threadFixture(state, now);
  return (
    <main className="flex h-dvh w-full flex-col">
      <nav
        aria-label="Thread fixtures"
        className="mx-auto flex w-full max-w-3xl shrink-0 gap-x-3 overflow-x-auto px-4 py-1.5 sm:px-8 text-xs whitespace-nowrap text-muted [scrollbar-width:none]"
      >
        {THREAD_STATES.map((name) => (
          <Link
            aria-current={name === state ? "page" : undefined}
            className="hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
            href={`/dev/bots/thread?state=${name}`}
            key={name}
          >
            {LABELS[name]}
          </Link>
        ))}
      </nav>
      <div className="flex min-h-0 flex-1 flex-col">
        <FixtureChat
          arrival={fixture.arrival}
          cardEdits={fixture.cardEdits}
          cards={fixture.cards}
          createdSessions={fixture.createdSessions}
          imageDrafts={fixture.imageDrafts}
          imageError={fixture.imageError}
          initialActions={fixture.initialActions}
          initialDraft={fixture.draft}
          initialNow={new Date(now).toISOString()}
          key={state}
          page={fixture.page}
          resolveCards
          script={fixture.script}
          stops={fixture.stops}
        />
      </div>
    </main>
  );
}
