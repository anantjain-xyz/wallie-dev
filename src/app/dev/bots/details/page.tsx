import { notFound } from "next/navigation";

import { AppShell } from "@/components/app-shell/app-shell";
import { isProductionDeploy } from "@/env/deploy";
import type { BotDetailsTab } from "@/features/bots/bot-details-panel";
import { BOT_PAGE_FRAME } from "@/features/bots/bot-page-frame";
import type { BotThreadPage } from "@/features/bots/bot-thread-contracts";

import { FIXTURE_BOT_IDS } from "../fixture-bot-list";
import { FixtureDetails } from "../fixture-details";
import { researchThread } from "../fixture-threads";

const TABS = new Set<string>(["profile", "instructions", "memory", "usage"]);

function thread(bot: string | undefined): BotThreadPage {
  if (bot === "archived") return researchThread("archived");
  const page = researchThread("active");
  if (bot === "long") {
    return {
      ...page,
      bot: {
        ...page.bot,
        name: "Release, deploy and incident watcher for the payments and billing platform teams",
        job: "Watches every release session for the payments and billing platform, flags blockers before the deploy window, and drafts a short summary for the incident channel.",
      },
    };
  }
  if (bot !== "default") return page;
  return {
    ...page,
    bot: {
      id: FIXTURE_BOT_IDS.wallie,
      name: "Wallie",
      status: "active",
      isDefault: true,
      job: "Keeps an eye on your sessions",
      look: "classic",
      color: "indigo",
    },
  };
}

/**
 * A bot's conversation with the Details panel open beside it, running the
 * real panel against fixture routes. `?bot=default|archived|long` picks the bot
 * (Research, a custom bot, by default; `long` has the longest name and a long job), `?tab=` the first tab, and
 * `?open=0` starts with the panel closed. `?shell=1` puts the conversation inside the real app
 * shell, as the Wallie tab does, so the docked panel's title bar sits beside the app's top bar.
 */
export default async function BotDetailsFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ bot?: string; open?: string; shell?: string; tab?: string }>;
}) {
  if (isProductionDeploy()) notFound();

  const params = await searchParams;
  const tab = params.tab && TABS.has(params.tab) ? (params.tab as BotDetailsTab) : "profile";
  const inShell = params.shell === "1";
  const details = (
    <FixtureDetails
      key={`${params.bot}-${tab}`}
      className={inShell ? BOT_PAGE_FRAME : undefined}
      defaultTab={tab}
      open={params.open !== "0"}
      page={thread(params.bot)}
    />
  );
  if (!inShell) return details;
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
      {details}
    </AppShell>
  );
}
