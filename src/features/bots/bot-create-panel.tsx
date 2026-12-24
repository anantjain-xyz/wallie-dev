"use client";

import { useId, type FormEvent, type KeyboardEvent, type Ref } from "react";

import {
  flashWallie,
  pokeWallie,
  WALLIE_POKE_HOST,
  wallieLookAt,
} from "@/components/shared/wallie-attention";
import { WallieBot } from "@/components/shared/wallie-avatar";
import { WALLIE_COLOR_VALUES } from "@/components/shared/wallie-looks";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { botJobProblem, type BotColor, type BotLook } from "@/lib/bots/appearance";
import { cn } from "@/lib/utils";

import { BotColorPicker, BotLookPicker } from "./bot-look-picker";
import {
  BOT_LIMITS,
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorCopy,
  botNameProblem,
  botNameProblemCopy,
  normalizeBotName,
  type BotManagementErrorCode,
} from "./bot-management-contracts";
import { BotAutoGrowTextarea, botJobCounter, botJobProblemCopy } from "./bot-profile-fields";
import {
  BOT_CREATE_TEMPLATES,
  type BotCreateTemplate,
  type BotCreateTemplateId,
} from "./bot-create-templates";
import { botInstructionsProblem } from "./bot-settings-contracts";
import { botInstructionsCounter, botInstructionsProblemCopy } from "./bot-settings-state";

export type BotCreateDraft = {
  /** The starting point last chosen; it stays marked while the member edits. */
  template: BotCreateTemplateId | null;
  name: string;
  job: string;
  look: BotLook;
  color: BotColor;
  instructions: string;
};

export function botCreateDraftFrom(template: BotCreateTemplate): BotCreateDraft {
  const { id, name, job, look, color, instructions } = template;
  return { template: id, name, job, look, color, instructions };
}

/** What the dialog opens with: the first template, as the prototype does. */
export const BOT_CREATE_INITIAL_DRAFT = botCreateDraftFrom(BOT_CREATE_TEMPLATES[0]!);

/** Motion key of the preview, so the pickers can make it react. */
export const BOT_CREATE_PREVIEW_KEY = "bot-create-preview";

type BotCreateField = "name" | "job" | "look" | "instructions";

/** The field a refusal is about, so it shows next to that field; null for the form as a whole. */
export function botCreateErrorField(error: BotManagementErrorCode): BotCreateField | null {
  switch (error) {
    case "name_taken":
    case "invalid_name":
      return "name";
    case "invalid_job":
      return "job";
    case "invalid_look":
    case "invalid_color":
      return "look";
    case "invalid_instructions":
      return "instructions";
    default:
      return null;
  }
}

/** Points the preview's eyes at the caret of a text field the member is typing in. */
function watchTyping(element: HTMLInputElement | HTMLTextAreaElement) {
  const box = element.getBoundingClientRect();
  const caret = element.selectionStart ?? element.value.length;
  const line = element.value.slice(0, caret).split("\n").at(-1) ?? "";
  wallieLookAt(box.left + Math.min(box.width - 24, 16 + line.length * 7.5), box.top + 22);
}

function BotCreateStage({ draft, mood }: { draft: BotCreateDraft; mood: "hello" | "sleeping" }) {
  const name = normalizeBotName(draft.name);
  return (
    <div
      aria-hidden="true"
      className="flex flex-col items-center justify-center gap-1 border-border bg-canvas px-6 pt-4 pb-6 text-center max-sm:-mx-[var(--overlay-gutter-inline)] max-sm:mb-4 max-sm:border-b max-sm:px-4 max-sm:pt-2 max-sm:pb-4 sm:border-e"
      data-bot-create-preview={`${draft.look} ${draft.color}`}
      {...WALLIE_POKE_HOST}
    >
      <span className="block" style={{ color: WALLIE_COLOR_VALUES[draft.color] }}>
        <WallieBot
          className="block h-auto w-56 overflow-visible max-sm:w-32"
          group={BOT_CREATE_PREVIEW_KEY}
          look={draft.look}
          mood={mood}
          motionKey={BOT_CREATE_PREVIEW_KEY}
        />
      </span>
      <p className="mt-1 max-w-full text-xl leading-7 font-bold tracking-tight [overflow-wrap:anywhere]">
        {name || "New bot"}
      </p>
      <p className="line-clamp-4 min-h-10 max-w-[26ch] text-sm leading-5 whitespace-pre-line text-muted [overflow-wrap:anywhere] max-sm:min-h-0">
        {draft.job.trim()}
      </p>
    </div>
  );
}

/**
 * The New bot form beside a live preview of the bot: templates to start from, its name, job,
 * look and colour, and optional instructions. Pure: the dialog owns the request. Problems show
 * once the member tried to create (`attempted`) or as soon as a field is over its limit, and a
 * refusal shows next to the field it is about.
 */
export function BotCreatePanel({
  activeCount,
  attempted,
  draft,
  error,
  nameRef,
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
  nameRef?: Ref<HTMLInputElement>;
  onCancel: () => void;
  onChange: (draft: BotCreateDraft) => void;
  onSubmit: () => void;
  pending: boolean;
}) {
  const id = useId();
  if (activeCount >= BOT_LIMITS.activePerMember) {
    return (
      <div className="sm:grid sm:grid-cols-[17.5rem_minmax(0,1fr)]" data-bot-create-at-cap="">
        <BotCreateStage draft={{ ...draft, name: "", job: "" }} mood="sleeping" />
        <div className="flex flex-col justify-center gap-4 sm:p-6">
          <p className="text-sm leading-6 text-foreground" role="status">
            You have {activeCount} active bots, the most a workspace allows. Archive one from its
            Details to make room; archived bots keep their conversations.
          </p>
          <DialogFooter className="mt-0">
            <Button className="ui-button min-h-9 text-sm" onClick={onCancel} type="button">
              Close
            </Button>
          </DialogFooter>
        </div>
      </div>
    );
  }

  const nameProblem = botNameProblem(draft.name);
  const shownNameProblem =
    nameProblem && (attempted || nameProblem !== "empty") ? nameProblem : null;
  const jobProblem = botJobProblem(draft.job);
  const jobCounter = botJobCounter(draft.job);
  const instructionsProblem = botInstructionsProblem(draft.instructions);
  const instructionsCounter = botInstructionsCounter(draft.instructions);
  const nameLength = Array.from(normalizeBotName(draft.name)).length;
  const errorField = error ? botCreateErrorField(error) : null;
  const fieldError = (field: BotCreateField) =>
    error && errorField === field ? (
      <p className="text-danger" data-bot-create-error={error} role="alert">
        {botManagementErrorCopy(error)}
      </p>
    ) : null;

  function change(patch: Partial<BotCreateDraft>) {
    onChange({ ...draft, ...patch });
  }

  function chooseTemplate(template: BotCreateTemplate) {
    onChange(botCreateDraftFrom(template));
    flashWallie(BOT_CREATE_PREVIEW_KEY, "happy", 1100);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    onSubmit();
  }

  function shortcut(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing)
      return;
    event.preventDefault();
    if (!pending) onSubmit();
  }

  return (
    <div className="sm:grid sm:grid-cols-[17.5rem_minmax(0,1fr)]">
      <BotCreateStage draft={draft} mood="hello" />
      <form
        className="min-w-0 space-y-5 sm:max-h-[min(44rem,calc(var(--wallie-visual-viewport-height)-6rem))] sm:overflow-y-auto sm:px-6 sm:pt-6"
        data-bot-create-form=""
        noValidate
        onKeyDown={shortcut}
        onSubmit={submit}
      >
        <div
          aria-label="Start from"
          className="flex flex-wrap gap-1.5 sm:pe-8"
          data-bot-create-templates=""
          role="group"
        >
          {BOT_CREATE_TEMPLATES.map((template) => (
            <button
              aria-pressed={draft.template === template.id}
              className={cn(
                "inline-flex min-h-8 items-center gap-1.5 rounded-content border bg-sheet py-1 ps-1.5 pe-2.5 text-sm font-medium whitespace-nowrap transition-[border-color,background-color] duration-150 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60",
                draft.template === template.id
                  ? "border-foreground bg-control-muted shadow-[inset_0_0_0_1px_var(--foreground)]"
                  : "border-border-strong hover:border-border-control hover:bg-control-hover",
              )}
              data-bot-create-template={template.id}
              disabled={pending}
              key={template.id}
              onClick={() => chooseTemplate(template)}
              type="button"
              {...WALLIE_POKE_HOST}
            >
              <span aria-hidden="true" style={{ color: WALLIE_COLOR_VALUES[template.color] }}>
                <WallieBot
                  className="block h-[1.15rem] w-6 overflow-visible"
                  head
                  look={template.look}
                  motionKey={`bot-create-template-${template.id}`}
                />
              </span>
              {template.label}
            </button>
          ))}
        </div>

        <div className="space-y-1.5">
          <label className="ui-label block text-foreground" htmlFor={`${id}-name`}>
            Name
          </label>
          <input
            aria-describedby={`${id}-name-hint`}
            aria-invalid={shownNameProblem || errorField === "name" ? true : undefined}
            autoComplete="off"
            className="ui-input w-full text-sm"
            disabled={pending}
            id={`${id}-name`}
            onChange={(event) => {
              change({ name: event.target.value });
              watchTyping(event.target);
            }}
            placeholder="Release watcher"
            ref={nameRef}
            value={draft.name}
          />
          <div className="flex items-start justify-between gap-4 text-sm" id={`${id}-name-hint`}>
            <div className="min-w-0 flex-1">
              {fieldError("name") ??
                (shownNameProblem ? (
                  <p className="text-danger">{botNameProblemCopy(shownNameProblem)}</p>
                ) : (
                  <p className="text-muted">Only you see it, in your bots and its conversation.</p>
                ))}
            </div>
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
          <div className="flex items-baseline justify-between gap-4">
            <label className="ui-label block text-foreground" htmlFor={`${id}-job`}>
              Job <span className="font-normal text-muted">(optional)</span>
            </label>
            {jobCounter ? (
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
          <BotAutoGrowTextarea
            aria-describedby={`${id}-job-hint`}
            aria-invalid={jobProblem || errorField === "job" ? true : undefined}
            className="text-sm"
            disabled={pending}
            id={`${id}-job`}
            maxRows={8}
            minRows={2}
            onChange={(event) => {
              change({ job: event.target.value });
              watchTyping(event.target);
            }}
            placeholder="What is this bot for?"
            value={draft.job}
          />
          <div className="text-sm empty:hidden" id={`${id}-job-hint`}>
            {fieldError("job") ??
              (jobProblem ? (
                <p className="text-danger">{botJobProblemCopy(jobProblem, draft.job)}</p>
              ) : null)}
          </div>
        </div>

        <div className="space-y-2">
          <p className="ui-label text-foreground" id={`${id}-look`}>
            Look
          </p>
          <BotLookPicker
            color={draft.color}
            disabled={pending}
            labelledBy={`${id}-look`}
            motionPrefix="bot-create"
            onChange={(look) => {
              change({ look });
              flashWallie(BOT_CREATE_PREVIEW_KEY, "happy", 1100);
            }}
            size={52}
            value={draft.look}
          />
          <p className="sr-only" id={`${id}-color`}>
            Colour
          </p>
          <BotColorPicker
            disabled={pending}
            labelledBy={`${id}-color`}
            onChange={(color) => {
              change({ color });
              pokeWallie(BOT_CREATE_PREVIEW_KEY);
            }}
            value={draft.color}
          />
          {fieldError("look")}
        </div>

        <div className="space-y-1.5">
          <label className="ui-label block text-foreground" htmlFor={`${id}-instructions`}>
            Instructions <span className="font-normal text-muted">(optional)</span>
          </label>
          <p className="text-sm leading-6 text-muted" id={`${id}-instructions-purpose`}>
            How it should answer you: its focus, tone or format. They can’t give it more access than
            you have, and it still asks before acting, with a card you confirm.
          </p>
          <BotAutoGrowTextarea
            aria-describedby={`${id}-instructions-purpose ${id}-instructions-problem`}
            aria-invalid={instructionsProblem || errorField === "instructions" ? true : undefined}
            className="text-sm"
            disabled={pending}
            id={`${id}-instructions`}
            maxRows={10}
            minRows={4}
            onChange={(event) => change({ instructions: event.target.value })}
            placeholder="How should it answer you?"
            value={draft.instructions}
          />
          <div className="flex min-h-5 items-start justify-between gap-4 text-sm">
            <div className="min-w-0 flex-1" id={`${id}-instructions-problem`}>
              {fieldError("instructions") ??
                (instructionsProblem ? (
                  <p className="text-danger">
                    {botInstructionsProblemCopy(instructionsProblem, draft.instructions)}
                  </p>
                ) : null)}
            </div>
            {instructionsCounter ? (
              <p
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  instructionsCounter.over ? "text-danger" : "text-muted",
                )}
              >
                <span className="sr-only">Characters used: </span>
                {instructionsCounter.text}
              </p>
            ) : null}
          </div>
        </div>

        {error && errorField === null ? (
          <p className="text-sm text-danger" data-bot-create-error={error} role="alert">
            {botManagementErrorCopy(error)}
          </p>
        ) : null}
        <DialogFooter className="mt-0 items-center sm:sticky sm:bottom-0 sm:z-[1] sm:-mx-6 sm:border-t sm:border-border sm:bg-overlay sm:px-6 sm:py-4">
          <Button
            className="ui-button min-h-9 text-sm"
            disabled={pending}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </Button>
          <Button
            aria-disabled={nameProblem || jobProblem || instructionsProblem ? true : undefined}
            className="ui-button-primary min-h-9 text-sm"
            disabled={pending}
            type="submit"
          >
            <ActionButtonLabel idle="Create bot" pending={pending} pendingLabel="Creating…" />
          </Button>
        </DialogFooter>
      </form>
    </div>
  );
}
