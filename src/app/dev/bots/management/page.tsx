import type { ReactNode } from "react";

import { FIXTURE_BOTS_AT_CAP } from "../fixture-bot-list";
import { FixtureCreate, FixtureIdentity, FixtureSwitcherChat } from "../fixture-management";
import { researchThread } from "../fixture-threads";

const instructions = `Watch sessions whose title starts with “Release”.
Lead with anything blocked or failing.`;

function Scenario({
  title,
  children,
  chat,
}: {
  title: string;
  children: ReactNode;
  chat?: boolean;
}) {
  return (
    <section aria-label={title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <h2 className="type-section-title">{title}</h2>
      {chat ? (
        <div className="h-[26rem] rounded-content border border-border bg-sheet px-4">
          {children}
        </div>
      ) : (
        children
      )}
    </section>
  );
}

/**
 * Several bots per member: the switcher in the chat header, New bot, and the
 * settings' name and archive section. The open menu and the archive
 * confirmation have their own routes (`/dev/bots/switcher`,
 * `/dev/bots/archive-confirm`), since each covers the page.
 */
export default function BotManagementFixturePage() {
  return (
    <main className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-10 px-4 py-8">
      <header className="grid gap-1">
        <h1 className="type-title">Bot management fixtures</h1>
        <p className="text-sm text-muted">
          The bot switcher, New bot, rename and archive with fixture data. No sign-in or database.
        </p>
      </header>
      <Scenario chat title="Another bot, with the switcher next to Settings">
        <FixtureSwitcherChat page={researchThread("active")} />
      </Scenario>
      <Scenario chat title="An archived bot: read-only">
        <FixtureSwitcherChat page={researchThread("archived")} />
      </Scenario>
      <Scenario title="New bot: empty">
        <FixtureCreate />
      </Scenario>
      <Scenario title="New bot: filled in">
        <FixtureCreate draft={{ name: "Release manager", instructions }} />
      </Scenario>
      <Scenario title="New bot: tried without a name">
        <FixtureCreate attempted />
      </Scenario>
      <Scenario title="New bot: name too long">
        <FixtureCreate draft={{ name: "A very long bot name ".repeat(5), instructions: "" }} />
      </Scenario>
      <Scenario title="New bot: name already used">
        <FixtureCreate draft={{ name: "Research", instructions: "" }} error="name_taken" />
      </Scenario>
      <Scenario title="New bot: refused at the cap by the server">
        <FixtureCreate draft={{ name: "One more", instructions: "" }} error="limit_reached" />
      </Scenario>
      <Scenario title="New bot: could not reach the server">
        <FixtureCreate draft={{ name: "Research", instructions }} error="network" />
      </Scenario>
      <Scenario title="New bot: creating">
        <FixtureCreate draft={{ name: "Research", instructions }} pending />
      </Scenario>
      <Scenario title={`New bot: at ${FIXTURE_BOTS_AT_CAP.length} active bots`}>
        <FixtureCreate activeCount={FIXTURE_BOTS_AT_CAP.length} />
      </Scenario>
      <Scenario title="Settings: the default bot">
        <FixtureIdentity botName="Wallie" isDefault />
      </Scenario>
      <Scenario title="Settings: rename">
        <FixtureIdentity state={{ draft: "Research and triage" }} />
      </Scenario>
      <Scenario title="Settings: renamed">
        <FixtureIdentity state={{ renamed: true }} />
      </Scenario>
      <Scenario title="Settings: rename refused">
        <FixtureIdentity state={{ draft: "Wallie", renameError: "name_taken" }} />
      </Scenario>
      <Scenario title="Settings: archive failed">
        <FixtureIdentity state={{ archiveError: "network" }} />
      </Scenario>
      <Scenario title="Settings: archived bot">
        <FixtureIdentity archived />
      </Scenario>
    </main>
  );
}
