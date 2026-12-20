import { FixtureSwitcherChat } from "../fixture-management";
import { researchThread } from "../fixture-threads";

/** The Bots menu open over a second bot's chat, with the archived group shown. */
export default function BotSwitcherFixturePage() {
  return (
    <main className="mx-auto flex h-[44rem] w-full max-w-3xl flex-col px-4 sm:px-8">
      <FixtureSwitcherChat open page={researchThread("active")} showArchived />
    </main>
  );
}
