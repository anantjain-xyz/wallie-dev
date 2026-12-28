import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { FIXTURE_BOTS } from "../fixture-bot-list";
import { FixtureArchivedBots } from "../fixture-sidebar";

/** Settings' Archived bots section: with archived bots, an Unarchive running and refused, none, loading, failed. */
export default function ArchivedBotsFixturePage() {
  if (isProductionDeploy()) notFound();

  const [first] = FIXTURE_BOTS.filter((bot) => bot.status === "archived");
  return (
    <main className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-10 px-4 py-8">
      <header className="grid gap-1">
        <h1 className="type-page-title">Archived bots fixtures</h1>
        <p className="text-sm text-muted">
          The Archived bots section of Settings with fixture data. No sign-in or database.
        </p>
      </header>
      <FixtureArchivedBots bots={FIXTURE_BOTS} />
      <FixtureArchivedBots
        actions={first ? { [first.id]: { phase: "failed", error: "limit_reached" } } : {}}
        bots={FIXTURE_BOTS}
      />
      <FixtureArchivedBots bots={FIXTURE_BOTS.filter((bot) => bot.status === "active")} />
      <FixtureArchivedBots bots={null} />
      <FixtureArchivedBots bots={[]} failed />
    </main>
  );
}
