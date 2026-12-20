"use client";

import { useReducer, useState } from "react";

import {
  BOT_CREATE_INITIAL_DRAFT,
  BotCreatePanel,
  type BotCreateDraft,
} from "@/features/bots/bot-create-panel";
import type {
  BotListEntry,
  BotManagementErrorCode,
} from "@/features/bots/bot-management-contracts";
import {
  botProfileReducer,
  initialBotProfileState,
  type BotProfileFieldStatus,
} from "@/features/bots/bot-profile-state";
import {
  BotProfileTab,
  initialBotArchiveState,
  type BotArchiveState,
} from "@/features/bots/bot-profile-tab";
import { BotSwitcher } from "@/features/bots/bot-switcher";
import type { BotSummary, BotThreadPage } from "@/features/bots/bot-thread-contracts";

import { FIXTURE_BOT_IDS, FIXTURE_BOTS } from "./fixture-bot-list";
import { FixtureChat } from "./fixture-chat";

/** The chat for a second bot, with the switcher in the header next to Settings. */
export function FixtureSwitcherChat({
  bots = FIXTURE_BOTS,
  open = false,
  page,
  showArchived,
}: {
  bots?: BotListEntry[];
  open?: boolean;
  /** Research's thread; its status also marks it in the list. */
  page: BotThreadPage;
  showArchived?: boolean;
}) {
  const status = page.bot.status;
  return (
    <FixtureChat
      headerActions={
        <BotSwitcher
          bots={bots.map((bot) => (bot.id === FIXTURE_BOT_IDS.research ? { ...bot, status } : bot))}
          currentBotId={FIXTURE_BOT_IDS.research}
          defaultOpen={open}
          defaultShowArchived={showArchived}
          onNewBot={() => undefined}
          workspaceSlug="acme"
        />
      }
      page={page}
    />
  );
}

/** The New bot dialog's body, framed as the dialog shows it at this width. */
export function FixtureCreate({
  activeCount = 3,
  attempted = false,
  draft = {},
  error = null,
  pending = false,
}: {
  activeCount?: number;
  attempted?: boolean;
  draft?: Partial<BotCreateDraft>;
  error?: BotManagementErrorCode | null;
  pending?: boolean;
}) {
  const [current, setCurrent] = useState<BotCreateDraft>({ ...BOT_CREATE_INITIAL_DRAFT, ...draft });
  const [tried, setTried] = useState(attempted);
  return (
    <div className="mx-auto w-full max-w-[56rem] overflow-hidden rounded-content border border-border bg-overlay shadow-sm max-sm:px-4 max-sm:pb-4">
      <BotCreatePanel
        activeCount={activeCount}
        attempted={tried}
        draft={current}
        error={error}
        onCancel={() => undefined}
        onChange={setCurrent}
        onSubmit={() => setTried(true)}
        pending={pending}
      />
    </div>
  );
}

const RESEARCH: BotSummary = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Research",
  status: "active",
  isDefault: false,
  job: "Find prior art for importer issues and summarise it.",
  look: "scout",
  color: "teal",
};

const WALLIE: BotSummary = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "Keeps an eye on your sessions",
  look: "classic",
  color: "indigo",
};

/**
 * The Details panel's Profile tab in one state, framed as the docked panel
 * shows it. Typing and picking work locally; nothing is saved.
 */
export function FixtureProfile({
  archive = {},
  bot = "research",
  draft = {},
  status = {},
}: {
  archive?: Partial<BotArchiveState>;
  bot?: "research" | "wallie" | "archived";
  /** The name and job fields, when they differ from the bot's. */
  draft?: { name?: string; job?: string; nameTried?: boolean };
  status?: Partial<Record<"name" | "job" | "appearance", BotProfileFieldStatus>>;
}) {
  const [summary, setSummary] = useState<BotSummary>(
    bot === "wallie" ? WALLIE : bot === "archived" ? { ...RESEARCH, status: "archived" } : RESEARCH,
  );
  const [state, dispatch] = useReducer(botProfileReducer, summary, (initial) => {
    const base = initialBotProfileState(initial);
    return {
      ...base,
      name: draft.name ?? base.name,
      job: draft.job ?? base.job,
      nameTried: draft.nameTried ?? false,
      status: { ...base.status, ...status },
    };
  });
  const [archiveState, setArchiveState] = useState<BotArchiveState>({
    ...initialBotArchiveState,
    ...archive,
  });
  return (
    <div className="mx-auto w-full max-w-[28rem] rounded-content border border-border bg-overlay">
      <p className="border-b border-border px-5 py-4 text-base font-semibold">Details</p>
      <div className="px-5 py-5">
        <BotProfileTab
          archive={archiveState}
          bot={summary}
          editor={{
            state,
            editName: (text) => dispatch({ type: "edited", field: "name", text }),
            editJob: (text) => dispatch({ type: "edited", field: "job", text }),
            commitName: async () => undefined,
            commitJob: async () => undefined,
            chooseLook: (look) => setSummary((current) => ({ ...current, look })),
            chooseColor: (color) => setSummary((current) => ({ ...current, color })),
          }}
          onArchive={() => setArchiveState((current) => ({ ...current, pending: true }))}
          onAskArchive={() => setArchiveState((current) => ({ ...current, confirming: true }))}
          onCancelArchive={() =>
            setArchiveState((current) => ({ ...current, confirming: false, error: null }))
          }
          onUnarchive={() => setArchiveState((current) => ({ ...current, pending: true }))}
        />
      </div>
    </div>
  );
}

/** The inline archive question in the Profile tab. */
export function FixtureArchiveConfirm({
  error = null,
  pending = false,
}: {
  error?: BotManagementErrorCode | null;
  pending?: boolean;
}) {
  return <FixtureProfile archive={{ confirming: true, error, pending }} />;
}
