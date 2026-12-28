import { notFound } from "next/navigation";

import { AppShell } from "@/components/app-shell/app-shell";
import { isProductionDeploy } from "@/env/deploy";
import { BOT_PAGE_FRAME } from "@/features/bots/bot-page-frame";

import { FixtureChat } from "../fixture-chat";
import { threadFixture } from "../fixture-thread-states";

/**
 * A long conversation inside the real app shell, laid out as the Wallie tab
 * does: for checking what scrolls. The thread is the only thing that should,
 * with its scrollbar at the window's edge.
 */
export default function BotShellFixturePage() {
  if (isProductionDeploy()) notFound();

  const now = new Date().getTime();
  const fixture = threadFixture("long", now);
  return (
    <AppShell
      onboarding={null}
      pathnameOverride="/w/acme/wallie"
      viewerAvatarUrl={null}
      viewerEmail="preview@example.com"
      viewerId="00000000-0000-4000-8000-0000000000bb"
      workspace={{ id: "00000000-0000-4000-8000-0000000000aa", name: "Acme", slug: "acme" }}
      workspaceAvatarUrl={null}
    >
      <div className={BOT_PAGE_FRAME}>
        <FixtureChat initialNow={new Date(now).toISOString()} page={fixture.page} />
      </div>
    </AppShell>
  );
}
