"use client";

import { useId, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { cn } from "@/lib/utils";

import {
  BOT_LIMITS,
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorCopy,
  botNameProblem,
  botNameProblemCopy,
  normalizeBotName,
  type BotManagementErrorCode,
} from "./bot-management-contracts";
import { botInstructionsProblem } from "./bot-settings-contracts";
import { botInstructionsCounter, botInstructionsProblemCopy } from "./bot-settings-state";

export type BotCreateDraft = { name: string; instructions: string };

/**
 * The New bot form: a name and optional instructions. Pure: the dialog owns
 * the request. Problems show once the member tried to create (`attempted`) or
 * as soon as a name is too long, so typing is not interrupted.
 */
export function BotCreatePanel({
  activeCount,
  attempted,
  draft,
  error,
  onCancel,
  onChange,
  onSubmit,
  pending,
}: {
  /** The member's active bots; at the cap the form explains instead of asking. */
  activeCount: number;
  attempted: boolean;
  draft: BotCreateDraft;
  error: BotManagementErrorCode | null;
  onCancel: () => void;
  onChange: (draft: BotCreateDraft) => void;
  onSubmit: () => void;
  pending: boolean;
}) {
  const id = useId();
  if (activeCount >= BOT_LIMITS.activePerMember) {
    return (
      <div className="space-y-4" data-bot-create-at-cap="">
        <p className="text-sm leading-6 text-foreground" role="status">
          You have {activeCount} active bots, the most a workspace allows. Archive one in its
          Settings to make room; archived bots keep their conversations.
        </p>
        <div className="flex justify-end">
          <button className="ui-button min-h-9 text-sm" onClick={onCancel} type="button">
            Close
          </button>
        </div>
      </div>
    );
  }

  const nameProblem = botNameProblem(draft.name);
  const shownNameProblem =
    nameProblem && (attempted || nameProblem !== "empty") ? nameProblem : null;
  const instructionsProblem = botInstructionsProblem(draft.instructions);
  const counter = botInstructionsCounter(draft.instructions);
  const nameLength = Array.from(normalizeBotName(draft.name)).length;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    onSubmit();
  }

  return (
    <form className="space-y-5" data-bot-create-form="" noValidate onSubmit={submit}>
      <div className="space-y-1.5">
        <label className="ui-label block text-foreground" htmlFor={`${id}-name`}>
          Name
        </label>
        <input
          aria-describedby={`${id}-name-hint`}
          aria-invalid={shownNameProblem || error === "name_taken" ? true : undefined}
          autoComplete="off"
          className="ui-input w-full text-sm"
          disabled={pending}
          id={`${id}-name`}
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="For example: Release manager"
          value={draft.name}
        />
        <div className="flex items-start justify-between gap-4 text-sm" id={`${id}-name-hint`}>
          <p className={cn("min-w-0 flex-1", shownNameProblem ? "text-danger" : "text-muted")}>
            {shownNameProblem
              ? botNameProblemCopy(shownNameProblem)
              : "Shown in your bots menu and at the top of its conversation. Only you see it."}
          </p>
          <p
            className={cn(
              "shrink-0 text-xs tabular-nums",
              nameLength > BOT_NAME_MAX_CHARACTERS ? "text-danger" : "text-muted",
            )}
          >
            <span className="sr-only">Characters used: </span>
            {nameLength}/{BOT_NAME_MAX_CHARACTERS}
          </p>
        </div>
      </div>
      <div className="space-y-1.5">
        <label className="ui-label block text-foreground" htmlFor={`${id}-instructions`}>
          Instructions <span className="font-normal text-muted">(optional)</span>
        </label>
        <p className="text-sm leading-6 text-muted" id={`${id}-instructions-purpose`}>
          How this bot should answer you: its focus, tone or format. They can’t give it more access
          than you have, and it still asks before acting, with a card you confirm. You can change
          them later in its Settings.
        </p>
        <textarea
          aria-describedby={`${id}-instructions-purpose ${id}-instructions-problem`}
          aria-invalid={instructionsProblem ? true : undefined}
          className="ui-textarea w-full resize-y text-sm"
          disabled={pending}
          id={`${id}-instructions`}
          onChange={(event) => onChange({ ...draft, instructions: event.target.value })}
          placeholder="For example: Watch sessions whose title starts with “Release”. Lead with anything blocked."
          rows={5}
          value={draft.instructions}
        />
        <div className="flex min-h-5 items-start justify-between gap-4 text-sm">
          <p className="min-w-0 flex-1 text-danger" id={`${id}-instructions-problem`}>
            {instructionsProblem
              ? botInstructionsProblemCopy(instructionsProblem, draft.instructions)
              : null}
          </p>
          {counter ? (
            <p
              className={cn(
                "shrink-0 text-xs tabular-nums",
                counter.over ? "text-danger" : "text-muted",
              )}
            >
              <span className="sr-only">Characters used: </span>
              {counter.text}
            </p>
          ) : null}
        </div>
      </div>
      {error ? (
        <p className="text-sm text-danger" data-bot-create-error={error} role="alert">
          {botManagementErrorCopy(error)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          className="ui-button min-h-9 text-sm"
          disabled={pending}
          onClick={onCancel}
          type="button"
        >
          Cancel
        </button>
        <button
          aria-disabled={nameProblem || instructionsProblem ? true : undefined}
          className="ui-button-primary min-h-9 text-sm"
          disabled={pending}
          type="submit"
        >
          <ActionButtonLabel idle="Create bot" pending={pending} pendingLabel="Creating…" />
        </button>
      </div>
    </form>
  );
}
