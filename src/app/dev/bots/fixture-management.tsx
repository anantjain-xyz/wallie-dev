"use client";

import { useState, type ReactNode } from "react";

import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { BotCreatePanel, type BotCreateDraft } from "@/features/bots/bot-create-panel";
import {
  BotIdentityPanel,
  initialBotIdentityState,
  type BotIdentityState,
} from "@/features/bots/bot-identity-panel";
import type {
  BotListEntry,
  BotManagementErrorCode,
} from "@/features/bots/bot-management-contracts";
import { BotSwitcher } from "@/features/bots/bot-switcher";
import type { BotThreadPage } from "@/features/bots/bot-thread-contracts";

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

function Sheet({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[36rem] rounded-content border border-border bg-sheet p-5 shadow-sm">
      <header className="space-y-1.5">
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        <p className="text-sm leading-6 text-muted">{description}</p>
      </header>
      <div className="mt-5">{children}</div>
    </div>
  );
}

/** The New bot dialog's body, laid out as the dialog shows it. */
export function FixtureCreate({
  activeCount = 3,
  attempted = false,
  draft = { name: "", instructions: "" },
  error = null,
  pending = false,
}: {
  activeCount?: number;
  attempted?: boolean;
  draft?: BotCreateDraft;
  error?: BotManagementErrorCode | null;
  pending?: boolean;
}) {
  const [current, setCurrent] = useState(draft);
  const [tried, setTried] = useState(attempted);
  return (
    <Sheet
      description="A private assistant with its own name, instructions and conversation. Only you can see it."
      title="New bot"
    >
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
    </Sheet>
  );
}

/** The top of a bot's settings: its name and archive state. */
export function FixtureIdentity({
  archived = false,
  botName = "Research",
  isDefault = false,
  state = {},
}: {
  archived?: boolean;
  botName?: string;
  isDefault?: boolean;
  state?: Partial<BotIdentityState>;
}) {
  const [identity, setIdentity] = useState<BotIdentityState>({
    ...initialBotIdentityState(botName),
    ...state,
  });
  return (
    <Sheet
      description={`Only you can see or change ${botName}’s settings.`}
      title={`${botName} settings`}
    >
      <BotIdentityPanel
        archived={archived}
        botName={botName}
        isDefault={isDefault}
        onDraftChange={(draft) =>
          setIdentity((current) => ({ ...current, draft, renameError: null }))
        }
        onRename={() => setIdentity((current) => ({ ...current, renaming: true }))}
        onRequestArchive={() => undefined}
        onUnarchive={() => setIdentity((current) => ({ ...current, archiving: true }))}
        state={identity}
      />
    </Sheet>
  );
}

/** The archive confirmation, open over the settings. */
export function FixtureArchiveConfirm({
  error = null,
  pending = false,
}: {
  error?: BotManagementErrorCode | null;
  pending?: boolean;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <FixtureIdentity />
      <div className="mt-4 flex justify-center">
        <button className="ui-button min-h-9 text-sm" onClick={() => setOpen(true)} type="button">
          Open the confirmation again
        </button>
      </div>
      <DestructiveConfirmationDialog
        actionLabel="Archive Research"
        actionTone="primary"
        description="Research stops any reply it is writing and can’t take new messages. Its conversation and usage stay; it moves to Archived in the Bots menu, where you can open it and unarchive it."
        errorMessage={
          error ? "Couldn’t reach the server. Check your connection and try again." : null
        }
        onConfirm={() => undefined}
        onOpenChange={setOpen}
        open={open}
        pending={pending}
        pendingLabel="Archiving…"
        title="Archive Research?"
      />
    </>
  );
}
