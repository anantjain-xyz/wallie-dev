import type { ReactNode } from "react";

import { FIXTURE_BOTS } from "../../fixture-bot-list";
import { FixtureBotNavState, FixtureDrawer, FixtureSidebar } from "../../fixture-sidebar";

function Scenario({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid content-start gap-2">
      <h2 className="type-section-title">{title}</h2>
      {children}
    </section>
  );
}

/**
 * The sidebar's bot list over fixture bots: the real desktop sidebar (rows
 * open `/dev/bots/sidebar/<botId>`, so the current row follows the URL),
 * the phone drawer, and the list's other states. No sign-in or database.
 */
export default function BotSidebarFixturePage() {
  return (
    <div className="flex min-h-svh">
      <FixtureSidebar />
      <main className="grid min-w-0 flex-1 content-start gap-8 px-4 py-6 sm:px-8">
        <header className="grid gap-1">
          <h1 className="type-title">Bot list fixtures</h1>
          <p className="text-sm text-muted">
            The member&rsquo;s active bots in the sidebar: one working, some unread, a long name and
            a long preview. Archived bots are in Settings (/dev/bots/archived).
          </p>
        </header>
        <Scenario title="Phone drawer">
          <FixtureDrawer />
        </Scenario>
        <div className="flex flex-wrap gap-8">
          <Scenario title="Before the first list">
            <FixtureBotNavState bots={null} />
          </Scenario>
          <Scenario title="No bot yet (opening Wallie creates it)">
            <FixtureBotNavState bots={[]} />
          </Scenario>
          <Scenario title="Last list kept while a re-read fails">
            <FixtureBotNavState bots={FIXTURE_BOTS} verified={false} />
          </Scenario>
        </div>
      </main>
    </div>
  );
}
