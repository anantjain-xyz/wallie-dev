"use client";

import { useId, type FormEvent, type Ref } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { cn } from "@/lib/utils";

import {
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorCopy,
  botNameProblem,
  botNameProblemCopy,
  normalizeBotName,
  type BotManagementErrorCode,
} from "./bot-management-contracts";

export type BotIdentityState = {
  /** The name field; starts as the bot's name. */
  draft: string;
  renaming: boolean;
  renameError: BotManagementErrorCode | null;
  /** The last rename succeeded and the field has not changed since. */
  renamed: boolean;
  /** Archive or unarchive in flight. */
  archiving: boolean;
  archiveError: BotManagementErrorCode | null;
};

export const initialBotIdentityState = (name: string): BotIdentityState => ({
  draft: name,
  renaming: false,
  renameError: null,
  renamed: false,
  archiving: false,
  archiveError: null,
});

/**
 * The top of the bot's settings: its name and whether it is archived. The
 * default bot keeps "Wallie" and cannot be archived, so it only explains that.
 * Pure: the dialog owns the requests and the archive confirmation.
 */
export function BotIdentityPanel({
  archiveButtonRef,
  archived,
  botName,
  isDefault,
  onDraftChange,
  onRename,
  onRequestArchive,
  onUnarchive,
  state,
}: {
  archiveButtonRef?: Ref<HTMLButtonElement>;
  archived: boolean;
  botName: string;
  isDefault: boolean;
  onDraftChange: (name: string) => void;
  onRename: () => void;
  /** Opens the archive confirmation. */
  onRequestArchive: () => void;
  onUnarchive: () => void;
  state: BotIdentityState;
}) {
  const id = useId();
  if (isDefault) {
    return (
      <section
        aria-labelledby={`${id}-heading`}
        className="space-y-1.5"
        data-bot-identity="default"
      >
        <h3 className="text-sm font-semibold text-foreground" id={`${id}-heading`}>
          Name
        </h3>
        <p className="text-sm text-foreground">{botName}</p>
        <p className="text-sm leading-6 text-muted">
          {botName} is your default bot: it keeps its name, can’t be archived, and is where notices
          about your sessions arrive. Create more bots from the Bots menu.
        </p>
      </section>
    );
  }

  const problem = botNameProblem(state.draft);
  const unchanged = normalizeBotName(state.draft) === botName;
  const length = Array.from(normalizeBotName(state.draft)).length;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.renaming || unchanged || problem || archived) return;
    onRename();
  }

  return (
    <div className="space-y-6" data-bot-identity={archived ? "archived" : "active"}>
      <form className="space-y-1.5" data-bot-rename-form="" noValidate onSubmit={submit}>
        <label className="ui-label block text-foreground" htmlFor={`${id}-name`}>
          Name
        </label>
        <div className="flex flex-wrap items-start gap-2">
          <input
            aria-describedby={`${id}-name-hint`}
            aria-invalid={problem || state.renameError === "name_taken" ? true : undefined}
            autoComplete="off"
            className="ui-input min-w-0 flex-1 basis-48 text-sm"
            disabled={state.renaming}
            id={`${id}-name`}
            onChange={(event) => onDraftChange(event.target.value)}
            readOnly={archived}
            value={state.draft}
          />
          {archived ? null : (
            <button
              aria-disabled={problem ? true : undefined}
              className="ui-button min-h-9 text-sm"
              disabled={state.renaming || unchanged}
              type="submit"
            >
              <ActionButtonLabel idle="Rename" pending={state.renaming} pendingLabel="Renaming…" />
            </button>
          )}
        </div>
        <div className="flex items-start justify-between gap-4 text-sm" id={`${id}-name-hint`}>
          {problem ? (
            <p className="min-w-0 flex-1 text-danger">{botNameProblemCopy(problem)}</p>
          ) : state.renameError ? (
            <p className="min-w-0 flex-1 text-danger" role="alert">
              {botManagementErrorCopy(state.renameError)}
            </p>
          ) : state.renamed && unchanged ? (
            <p className="min-w-0 flex-1 text-muted" data-bot-renamed="" role="status">
              Renamed.
            </p>
          ) : (
            <p className="min-w-0 flex-1 text-muted">
              {archived
                ? "An archived bot can’t be renamed."
                : "Names are unique among your bots, ignoring case."}
            </p>
          )}
          <p
            className={cn(
              "shrink-0 text-xs tabular-nums",
              length > BOT_NAME_MAX_CHARACTERS ? "text-danger" : "text-muted",
            )}
          >
            <span className="sr-only">Characters used: </span>
            {length}/{BOT_NAME_MAX_CHARACTERS}
          </p>
        </div>
      </form>

      <section aria-labelledby={`${id}-archive-heading`} className="space-y-2" data-bot-archive="">
        <h3 className="text-sm font-semibold text-foreground" id={`${id}-archive-heading`}>
          {archived ? "Archived" : "Archive"}
        </h3>
        <p className="text-sm leading-6 text-muted">
          {archived
            ? `${botName} is archived: its conversation is read-only and it doesn’t reply. Unarchive it to talk to it again.`
            : `Archiving stops any reply ${botName} is writing and makes its conversation read-only. Its messages and usage stay; it moves to Archived in the Bots menu, where you can open it and unarchive it.`}
        </p>
        {state.archiveError ? (
          <p className="text-sm text-danger" role="alert">
            {botManagementErrorCopy(state.archiveError)}
          </p>
        ) : null}
        <button
          className="ui-button min-h-9 text-sm"
          data-bot-archive-button={archived ? "unarchive" : "archive"}
          disabled={state.archiving}
          onClick={archived ? onUnarchive : onRequestArchive}
          ref={archiveButtonRef}
          type="button"
        >
          <ActionButtonLabel
            idle={archived ? `Unarchive ${botName}` : `Archive ${botName}…`}
            pending={state.archiving}
            pendingLabel={archived ? "Unarchiving…" : "Archiving…"}
          />
        </button>
      </section>
    </div>
  );
}
