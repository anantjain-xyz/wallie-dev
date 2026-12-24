"use client";

import { usePathname } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";

import { WorkspaceNavigation } from "@/components/app-shell/navigation-motion";
import { WorkspaceDrawerNavigation } from "@/components/app-shell/workspace-drawer-navigation";
import {
  ShellNavIcon,
  WorkspaceSidebar,
  type ShellNavItem,
} from "@/components/app-shell/workspace-sidebar";
import { ArchivedBotsView, type ArchivedBotAction } from "@/features/bots/bot-list-archived";
import type { BotListEntry } from "@/features/bots/bot-management-contracts";
import { BotNavView } from "@/features/bots/bot-nav-list";
import { BotUnreadContext } from "@/features/bots/bot-unread-context";
import type {
  BotUnreadSnapshot,
  BotUnreadSubscription,
} from "@/features/bots/bot-unread-subscription";
import { botUnreadTotal } from "@/features/bots/bot-management-contracts";
import { Section } from "@/features/settings/settings-ui";

import { FIXTURE_BOTS } from "./fixture-bot-list";
import { FixtureSessionsProvider } from "./fixture-sessions";

/** Where the fixture's Wallie tab lives: its bots open under it, so the current row follows the URL. */
export const FIXTURE_SIDEBAR_HREF = "/dev/bots/sidebar";

const ITEMS: Omit<ShellNavItem, "active">[] = [
  { id: "bots", label: "Wallie", href: FIXTURE_SIDEBAR_HREF },
  { id: "inbox", label: "Inbox", href: "#inbox" },
  { id: "sessions", label: "Sessions", href: "#sessions" },
  { id: "insights", label: "Analytics", href: "#analytics" },
  { id: "factory", label: "Factory", href: "#factory" },
  { id: "workspace", label: "Workspace", href: "#workspace" },
  { id: "settings", label: "Settings", href: "/dev/bots/archived" },
];

/** A stand-in for the browser's bot subscription that always answers `snapshot`. */
function fixtureSubscription(snapshot: BotUnreadSnapshot): BotUnreadSubscription {
  return {
    workspaceId: "00000000-0000-4000-8000-00000000f1a7",
    workspaceSlug: "acme",
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    getServerSnapshot: () => snapshot,
    reportVerifiedUnread: () => {},
    refresh: () => {},
    start: () => () => {},
    dispose: () => {},
  };
}

export function FixtureBotsProvider({
  bots = FIXTURE_BOTS,
  children,
}: {
  bots?: readonly BotListEntry[];
  children: ReactNode;
}) {
  const [subscription] = useState(() =>
    fixtureSubscription({ status: "ready", bots, unread: botUnreadTotal(bots) }),
  );
  return <BotUnreadContext.Provider value={subscription}>{children}</BotUnreadContext.Provider>;
}

const linkProps = (item: Omit<ShellNavItem, "active">) => ({ href: item.href, prefetch: false });

/** The real desktop sidebar over fixture bots and sessions: bot rows link to this route, so the current row moves. */
export function FixtureSidebar() {
  const pathname = usePathname() ?? FIXTURE_SIDEBAR_HREF;
  const ref = useRef<HTMLElement>(null);
  return (
    <FixtureBotsProvider>
      <FixtureSessionsProvider>
        <WorkspaceSidebar
          getLinkProps={linkProps}
          items={ITEMS.map((item) => ({ ...item, active: item.id === "bots" }))}
          pathname={pathname}
          rail={{}}
          sessions={{ id: "00000000-0000-4000-8000-00000000f1a7", slug: "acme" }}
          sidebarRef={ref}
          wideContent={false}
        />
      </FixtureSessionsProvider>
    </FixtureBotsProvider>
  );
}

/** The phone drawer's navigation, laid out as the open sheet shows it. */
export function FixtureDrawer() {
  return (
    <FixtureBotsProvider>
      <div className="flex h-[46rem] w-[min(20rem,calc(100vw-3.5rem))] flex-col rounded-overlay border border-(--panel-edge) bg-overlay p-4 shadow-[var(--shadow-elevated)]">
        <WorkspaceDrawerNavigation
          getLinkProps={linkProps}
          items={ITEMS.map((item) => ({ ...item, active: item.id === "bots" }))}
          sections={{}}
          workspaceName="Acme"
        />
      </div>
    </FixtureBotsProvider>
  );
}

/** One state of the list on its own, at the sidebar's width. */
export function FixtureBotNavState({
  bots,
  verified = true,
}: {
  bots: readonly BotListEntry[] | null;
  verified?: boolean;
}) {
  const pathname = usePathname() ?? FIXTURE_SIDEBAR_HREF;
  return (
    <div className="w-60 rounded-panel border border-(--panel-edge) bg-panel shadow-(--shadow-panel) p-2">
      <WorkspaceNavigation className="flex flex-col" pathname={pathname}>
        <BotNavView
          bots={bots}
          href={FIXTURE_SIDEBAR_HREF}
          icon={<ShellNavIcon id="bots" />}
          linkProps={(href) => ({ href, prefetch: false })}
          onNewBot={() => {}}
          pathname={pathname}
          verified={verified}
        />
      </WorkspaceNavigation>
    </div>
  );
}

/** Settings' Archived bots section with fixture bots; Unarchive only marks the row. */
export function FixtureArchivedBots({
  actions: initial = {},
  bots,
  failed,
}: {
  actions?: Record<string, ArchivedBotAction>;
  bots: readonly BotListEntry[] | null;
  failed?: boolean;
}) {
  const [actions, setActions] = useState(initial);
  return (
    <Section
      tagline="Archived bots keep their conversation and usage. Open one to read it, or unarchive it to talk to it again."
      title="Archived bots"
    >
      <ArchivedBotsView
        actions={actions}
        bots={bots}
        failed={failed}
        onRetry={() => {}}
        onUnarchive={(bot) =>
          setActions((current) => ({ ...current, [bot.id]: { phase: "pending" } }))
        }
        workspaceSlug="acme"
      />
    </Section>
  );
}
