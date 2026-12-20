import type { ReactNode } from "react";

import { FIXTURE_BOTS_AT_CAP } from "../fixture-bot-list";
import { FixtureChat } from "../fixture-chat";
import { FixtureCreate, FixtureProfile } from "../fixture-management";
import { researchThread } from "../fixture-threads";

const instructions = `Watch sessions whose title starts with “Release”.
Lead with anything blocked or failing.`;
const longJob =
  `Watches every release session, reads its plan and build, and tells me what is blocked. `.repeat(
    8,
  );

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
 * Several bots per member: a second bot's chat, New bot's body and the
 * Details panel's Profile tab, one state each. The sidebar's bot list is
 * `/dev/bots/sidebar` and Settings' archived bots `/dev/bots/archived`; the
 * live New bot dialog and the live Details panel have their own routes
 * (`/dev/bots/create`, `/dev/bots/details`), since each covers the page.
 */
export default function BotManagementFixturePage() {
  return (
    <main className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-10 px-4 py-8">
      <header className="grid gap-1">
        <h1 className="type-title">Bot management fixtures</h1>
        <p className="text-sm text-muted">
          A second bot, New bot and a bot’s profile with fixture data. No sign-in or database.
        </p>
      </header>
      <Scenario chat title="Another bot">
        <FixtureChat page={researchThread("active")} />
      </Scenario>
      <Scenario chat title="An archived bot: read-only">
        <FixtureChat page={researchThread("archived")} />
      </Scenario>
      <Scenario title="New bot: opened (the first template)">
        <FixtureCreate />
      </Scenario>
      <Scenario title="New bot: another template">
        <FixtureCreate
          draft={{
            template: "release",
            name: "Release watcher",
            job: "Watches release sessions and flags blockers",
            look: "sparky",
            color: "orange",
            instructions,
          }}
        />
      </Scenario>
      <Scenario title="New bot: blank, tried without a name">
        <FixtureCreate
          attempted
          draft={{
            template: "blank",
            name: "",
            job: "",
            look: "boxy",
            color: "sky",
            instructions: "",
          }}
        />
      </Scenario>
      <Scenario title="New bot: name and job too long">
        <FixtureCreate
          draft={{ name: "A very long bot name ".repeat(5), job: longJob, template: null }}
        />
      </Scenario>
      <Scenario title="New bot: name already used">
        <FixtureCreate draft={{ name: "Research" }} error="name_taken" />
      </Scenario>
      <Scenario title="New bot: job refused by the server">
        <FixtureCreate error="invalid_job" />
      </Scenario>
      <Scenario title="New bot: refused at the cap by the server">
        <FixtureCreate draft={{ name: "One more" }} error="limit_reached" />
      </Scenario>
      <Scenario title="New bot: could not reach the server">
        <FixtureCreate error="network" />
      </Scenario>
      <Scenario title="New bot: creating">
        <FixtureCreate pending />
      </Scenario>
      <Scenario title={`New bot: at ${FIXTURE_BOTS_AT_CAP.length} active bots`}>
        <FixtureCreate activeCount={FIXTURE_BOTS_AT_CAP.length} />
      </Scenario>
      <Scenario title="Profile: a custom bot">
        <FixtureProfile />
      </Scenario>
      <Scenario title="Profile: the default bot">
        <FixtureProfile bot="wallie" />
      </Scenario>
      <Scenario title="Profile: saving a rename, job saved">
        <FixtureProfile
          draft={{ name: "Research and triage" }}
          status={{ name: { phase: "saving" }, job: { phase: "saved" } }}
        />
      </Scenario>
      <Scenario title="Profile: rename refused, look saved">
        <FixtureProfile
          draft={{ name: "Wallie" }}
          status={{
            name: { phase: "failed", error: "name_taken" },
            appearance: { phase: "saved" },
          }}
        />
      </Scenario>
      <Scenario title="Profile: empty name, job too long">
        <FixtureProfile draft={{ name: "", nameTried: true, job: longJob }} />
      </Scenario>
      <Scenario title="Profile: colour refused">
        <FixtureProfile status={{ appearance: { phase: "failed", error: "invalid_color" } }} />
      </Scenario>
      <Scenario title="Profile: archive failed">
        <FixtureProfile archive={{ confirming: true, error: "network" }} />
      </Scenario>
      <Scenario title="Profile: archived bot">
        <FixtureProfile bot="archived" />
      </Scenario>
    </main>
  );
}
