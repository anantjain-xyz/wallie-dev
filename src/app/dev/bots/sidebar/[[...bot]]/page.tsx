import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { isProductionDeploy } from "@/env/deploy";

import { FIXTURE_BOTS } from "../../fixture-bot-list";
import { FIXTURE_SIDEBAR_SESSIONS } from "../../fixture-session-list";
import { FixtureSessionNavState } from "../../fixture-sessions";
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
  if (isProductionDeploy()) notFound();

  return (
    <div className="flex min-h-svh">
      <FixtureSidebar />
      <main className="grid min-w-0 flex-1 content-start gap-8 px-4 py-6 sm:px-8">
        <header className="grid gap-1">
          <h1 className="type-page-title">Sidebar fixtures</h1>
          <p className="text-sm text-muted">
            The member&rsquo;s active bots in the sidebar: one working, some unread, a long name and
            a long preview. Archived bots are in Settings (/dev/bots/archived). Under Sessions, the
            workspace&rsquo;s unarchived sessions: pins, then recents.
          </p>
        </header>
        <div className="flex flex-wrap gap-8">
          <Scenario title="Sessions: a row's actions (shown on hover or focus)">
            <FixtureSessionNavState forceActions list={FIXTURE_SIDEBAR_SESSIONS} />
          </Scenario>
          <Scenario title="Sessions: one open">
            <FixtureSessionNavState current={230} list={FIXTURE_SIDEBAR_SESSIONS} />
          </Scenario>
          <Scenario title="Sessions: collapsed">
            <FixtureSessionNavState collapsed list={FIXTURE_SIDEBAR_SESSIONS} />
          </Scenario>
          <Scenario title="Sessions: before the first list">
            <FixtureSessionNavState list={null} />
          </Scenario>
          <Scenario title="Sessions: none active">
            <FixtureSessionNavState list={{ hasMore: false, pinned: [], recent: [] }} />
          </Scenario>
          <Scenario title="Sessions: last list kept while a re-read fails">
            <FixtureSessionNavState list={FIXTURE_SIDEBAR_SESSIONS} verified={false} />
          </Scenario>
        </div>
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
