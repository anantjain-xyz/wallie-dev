"use client";

import { useEffect, useId, useRef } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { flashWallie, pokeWallie, WALLIE_POKE_HOST } from "@/components/shared/wallie-attention";
import { WallieBot } from "@/components/shared/wallie-avatar";
import { WALLIE_COLOR_VALUES } from "@/components/shared/wallie-looks";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { botJobProblem } from "@/lib/bots/appearance";
import { cn } from "@/lib/utils";

import { BotColorPicker, BotLookPicker } from "./bot-look-picker";
import {
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorCopy,
  botNameProblem,
  botNameProblemCopy,
  normalizeBotName,
  type BotManagementErrorCode,
} from "./bot-management-contracts";
import { BotAutoGrowTextarea, botJobCounter, botJobProblemCopy } from "./bot-profile-fields";
import type { BotProfileEditor, BotProfileFieldStatus } from "./bot-profile-state";
import type { BotSummary } from "./bot-thread-contracts";

export type BotArchiveState = {
  /** The inline "Archive …?" question is showing. */
  confirming: boolean;
  /** Archive or unarchive in flight. */
  pending: boolean;
  error: BotManagementErrorCode | null;
};

export const initialBotArchiveState: BotArchiveState = {
  confirming: false,
  pending: false,
  error: null,
};

function FieldStatus({ status }: { status: BotProfileFieldStatus }) {
  if (status.phase === "saving") {
    return (
      <p className="text-muted" role="status">
        Saving…
      </p>
    );
  }
  if (status.phase === "saved") {
    return (
      <p
        className="inline-flex items-center gap-1 text-success"
        data-bot-profile-saved=""
        role="status"
      >
        <CheckIcon aria-hidden="true" className="size-3.5" />
        Saved
      </p>
    );
  }
  if (status.phase === "failed") {
    return (
      <p className="text-danger" role="alert">
        {botManagementErrorCopy(status.error)}
      </p>
    );
  }
  return null;
}

/**
 * The Profile tab: the bot drawn as it looks, its name, job, look and colour, and archiving.
 * Each field saves as the member leaves it (or picks a look or colour). The default bot keeps
 * its name, look and colour but has a job; an archived bot is read-only until unarchived.
 */
export function BotProfileTab({
  archive,
  bot,
  editor,
  onArchive,
  onAskArchive,
  onCancelArchive,
  onUnarchive,
}: {
  archive: BotArchiveState;
  bot: BotSummary;
  editor: Pick<
    BotProfileEditor,
    "state" | "editName" | "editJob" | "commitName" | "commitJob" | "chooseLook" | "chooseColor"
  >;
  onArchive: () => void;
  onAskArchive: () => void;
  onCancelArchive: () => void;
  onUnarchive: () => void;
}) {
  const id = useId();
  const archived = bot.status !== "active";
  const { state } = editor;
  const nameProblem = botNameProblem(state.name);
  const shownNameProblem =
    nameProblem && (state.nameTried || nameProblem !== "empty") ? nameProblem : null;
  const nameLength = Array.from(normalizeBotName(state.name)).length;
  const jobProblem = botJobProblem(state.job);
  const jobCounter = botJobCounter(state.job);
  const nameEditable = !bot.isDefault && !archived;
  // The bot's own motion key, shared with its other avatars on the page.
  const motionKey = `bot-${bot.id}`;

  // The question takes focus when it appears, and Cancel gives it back to Archive bot.
  const askRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(archive.confirming);
  useEffect(() => {
    if (archive.confirming && !wasConfirming.current) confirmRef.current?.focus();
    if (!archive.confirming && wasConfirming.current && !archive.pending)
      askRef.current?.focus({ preventScroll: true });
    wasConfirming.current = archive.confirming;
  }, [archive.confirming, archive.pending]);
  // Archiving or unarchiving swaps the button that had focus; hand focus to its replacement.
  const unarchiveRef = useRef<HTMLButtonElement>(null);
  const wasArchived = useRef(archived);
  useEffect(() => {
    if (archived === wasArchived.current) return;
    wasArchived.current = archived;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost) (archived ? unarchiveRef : askRef).current?.focus({ preventScroll: true });
  }, [archived]);

  return (
    <div
      className="space-y-5"
      data-bot-profile={bot.isDefault ? "default" : archived ? "archived" : "active"}
    >
      <div
        aria-hidden="true"
        className="grid place-items-center rounded-content border border-border bg-control-muted pt-4 pb-3"
        data-bot-profile-preview={`${bot.look} ${bot.color}`}
        {...WALLIE_POKE_HOST}
      >
        <span className="block" style={{ color: WALLIE_COLOR_VALUES[bot.color] }}>
          <WallieBot
            className="block h-auto w-36 overflow-visible"
            group={bot.id}
            look={bot.look}
            mood={archived ? "sleeping" : "idle"}
            motionKey={motionKey}
          />
        </span>
      </div>

      <div className="space-y-1.5">
        <label className="ui-label block text-foreground" htmlFor={`${id}-name`}>
          Name
        </label>
        <input
          aria-describedby={`${id}-name-hint`}
          aria-invalid={shownNameProblem || state.status.name.phase === "failed" ? true : undefined}
          autoComplete="off"
          className="ui-input w-full text-sm read-only:bg-canvas read-only:text-muted"
          id={`${id}-name`}
          onBlur={() => void editor.commitName()}
          onChange={(event) => editor.editName(event.target.value)}
          onKeyDown={(event) => {
            // Enter that confirms composed text (an IME) belongs to the text, not to saving.
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void editor.commitName();
            }
          }}
          readOnly={!nameEditable}
          value={nameEditable ? state.name : bot.name}
        />
        <div className="flex items-start justify-between gap-4 text-sm" id={`${id}-name-hint`}>
          <div className="min-w-0 flex-1">
            {bot.isDefault ? (
              <p className="text-muted">
                {bot.name} is your default bot: it keeps its name, look and colour, can’t be
                archived, and is where notices about your sessions arrive.
              </p>
            ) : archived ? (
              <p className="text-muted">An archived bot can’t be renamed.</p>
            ) : shownNameProblem ? (
              <p className="text-danger">{botNameProblemCopy(shownNameProblem)}</p>
            ) : state.status.name.phase === "idle" ? (
              <p className="text-muted">Names are unique among your bots, ignoring case.</p>
            ) : (
              <FieldStatus status={state.status.name} />
            )}
          </div>
          {nameEditable ? (
            <p
              className={cn(
                "shrink-0 text-xs tabular-nums",
                nameLength > BOT_NAME_MAX_CHARACTERS ? "text-danger" : "text-muted",
              )}
            >
              <span className="sr-only">Characters used: </span>
              {nameLength}/{BOT_NAME_MAX_CHARACTERS}
            </p>
          ) : null}
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="ui-label block text-foreground" htmlFor={`${id}-job`}>
          Job
        </label>
        <BotAutoGrowTextarea
          aria-describedby={`${id}-job-hint`}
          aria-invalid={jobProblem || state.status.job.phase === "failed" ? true : undefined}
          className="text-sm read-only:bg-canvas read-only:text-muted"
          id={`${id}-job`}
          maxRows={10}
          minRows={2}
          onBlur={() => void editor.commitJob()}
          onChange={(event) => editor.editJob(event.target.value)}
          onKeyDown={(event) => {
            const chord = event.metaKey || event.ctrlKey;
            if (event.key === "Enter" && chord && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void editor.commitJob();
            }
          }}
          placeholder={archived ? undefined : "What is this bot for?"}
          readOnly={archived}
          value={archived ? bot.job : state.job}
        />
        <div
          className="flex min-h-5 items-start justify-between gap-4 text-sm"
          id={`${id}-job-hint`}
        >
          <div className="min-w-0 flex-1">
            {jobProblem && !archived ? (
              <p className="text-danger">{botJobProblemCopy(jobProblem, state.job)}</p>
            ) : state.status.job.phase === "idle" ? (
              <p className="text-muted">
                {archived
                  ? "An archived bot’s job can’t change."
                  : "Shown under its name. Saved when you leave the field."}
              </p>
            ) : (
              <FieldStatus status={state.status.job} />
            )}
          </div>
          {jobCounter && !archived ? (
            <p
              className={cn(
                "shrink-0 text-xs tabular-nums",
                jobCounter.over ? "text-danger" : "text-muted",
              )}
              data-bot-job-counter=""
            >
              <span className="sr-only">Characters used: </span>
              {jobCounter.text}
            </p>
          ) : null}
        </div>
      </div>

      {nameEditable ? (
        <div className="space-y-2" data-bot-profile-look="">
          <div className="flex min-h-5 items-baseline justify-between gap-4 text-sm">
            <p className="ui-label text-foreground" id={`${id}-look`}>
              Look
            </p>
            {state.status.appearance.phase === "failed" ? null : (
              <FieldStatus status={state.status.appearance} />
            )}
          </div>
          <BotLookPicker
            color={bot.color}
            labelledBy={`${id}-look`}
            motionPrefix={motionKey}
            onChange={(look) => {
              editor.chooseLook(look);
              flashWallie(motionKey, "happy", 1200);
            }}
            value={bot.look}
          />
          <p className="sr-only" id={`${id}-color`}>
            Colour
          </p>
          <BotColorPicker
            labelledBy={`${id}-color`}
            onChange={(color) => {
              editor.chooseColor(color);
              pokeWallie(motionKey);
            }}
            value={bot.color}
          />
          {state.status.appearance.phase === "failed" ? (
            <div className="text-sm">
              <FieldStatus status={state.status.appearance} />
            </div>
          ) : null}
        </div>
      ) : null}

      {bot.isDefault ? null : (
        <section
          aria-labelledby={`${id}-archive`}
          className="space-y-2 border-t border-border pt-5"
          data-bot-archive={archived ? "archived" : archive.confirming ? "confirming" : "active"}
        >
          <h3 className="sr-only" id={`${id}-archive`}>
            {archived ? "Archived" : "Archive"}
          </h3>
          {archived ? (
            <>
              <p className="text-sm leading-6 text-muted">
                {bot.name} is archived: its conversation is read-only and it doesn’t reply.
                Unarchive it to talk to it again.
              </p>
              <Button
                className="ui-button min-h-9 text-sm"
                data-bot-archive-button="unarchive"
                disabled={archive.pending}
                onClick={onUnarchive}
                ref={unarchiveRef}
                type="button"
              >
                <ActionButtonLabel
                  idle="Unarchive"
                  pending={archive.pending}
                  pendingLabel="Unarchiving…"
                />
              </Button>
            </>
          ) : archive.confirming ? (
            <div className="space-y-2" role="group" aria-labelledby={`${id}-archive-question`}>
              <p className="text-sm font-medium text-foreground" id={`${id}-archive-question`}>
                Archive {bot.name}?
              </p>
              <p className="text-sm leading-6 text-muted">
                It stops any reply it is writing and can’t take new messages. Its conversation and
                usage stay, and you can unarchive it from Archived bots in Settings.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  className="ui-button-danger min-h-9 text-sm"
                  data-bot-archive-button="confirm"
                  disabled={archive.pending}
                  onClick={onArchive}
                  ref={confirmRef}
                  type="button"
                >
                  <ActionButtonLabel
                    idle="Archive"
                    pending={archive.pending}
                    pendingLabel="Archiving…"
                  />
                </Button>
                <Button
                  className="ui-button min-h-9 border-transparent bg-transparent text-sm"
                  disabled={archive.pending}
                  onClick={onCancelArchive}
                  type="button"
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <button
              className="-ms-3 inline-flex min-h-9 items-center rounded-control px-3 text-sm font-medium text-danger outline-none hover:bg-danger-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              data-bot-archive-button="archive"
              onClick={onAskArchive}
              ref={askRef}
              type="button"
            >
              Archive bot…
            </button>
          )}
          {archive.error ? (
            <p className="text-sm text-danger" role="alert">
              {botManagementErrorCopy(archive.error)}
            </p>
          ) : null}
        </section>
      )}
    </div>
  );
}
