import type { BotDetailsTab } from "@/features/bots/bot-details-panel";
import type { BotThreadPage } from "@/features/bots/bot-thread-contracts";

import { FIXTURE_BOT_IDS } from "../fixture-bot-list";
import { FixtureDetails } from "../fixture-details";
import { researchThread } from "../fixture-threads";

const TABS = new Set<string>(["profile", "instructions", "memory", "usage"]);

function thread(bot: string | undefined): BotThreadPage {
  if (bot === "archived") return researchThread("archived");
  const page = researchThread("active");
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
 * real panel against fixture routes. `?bot=default|archived` picks the bot
 * (Research, a custom bot, by default), `?tab=` the first tab, and
 * `?open=0` starts with the panel closed.
 */
export default async function BotDetailsFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ bot?: string; open?: string; tab?: string }>;
}) {
  const params = await searchParams;
  const tab = params.tab && TABS.has(params.tab) ? (params.tab as BotDetailsTab) : "profile";
  return (
    <FixtureDetails
      key={`${params.bot}-${tab}`}
      defaultTab={tab}
      open={params.open !== "0"}
      page={thread(params.bot)}
    />
  );
}
