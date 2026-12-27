"use client";

import { useId, type FormEvent } from "react";

import { TimeDisplay } from "@/components/shared/time-display";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { BOT_INSTRUCTIONS_MAX_CHARACTERS } from "@/lib/bots/contracts";
import type { BotMemberSpend } from "@/lib/bots/spend-contracts";
import { cn } from "@/lib/utils";

import {
  botInstructionsProblem,
  type BotUsageSummary,
  type BotUsageWindow,
} from "./bot-settings-contracts";
import {
  BOT_USAGE_WINDOW_LABEL,
  botInstructionsCounter,
  botInstructionsProblemCopy,
  botSettingsDirty,
  botSettingsLoadErrorCopy,
  botSettingsSaveErrorCopy,
  botUsageCell,
  botUsageRepliesSummary,
  botUsageWindowCoverage,
  formatBotCost,
  formatBotTokens,
  type BotSettingsState,
} from "./bot-settings-state";
import { BotSpendAllowance } from "./bot-spend-allowance";

type BotSettingsPanelProps = {
  archived: boolean;
  botName: string;
  onCancel: () => void;
  onChange: (text: string) => void;
  /** Loads the settings again: after a failed load, or to take the saved text after a stale save. */
  onReload: () => void;
  onSave: () => void;
  /** The Details panel shows the instructions and the usage on separate tabs. */
  part: "instructions" | "usage";
  state: BotSettingsState;
};

/**
 * The owner's instructions or what the bot used, as the Details panel's
 * Instructions and Usage tabs show them; one read loads both. Pure: the panel
 * owns the requests.
 */
export function BotSettingsPanel(props: BotSettingsPanelProps) {
  const { botName, onReload, part, state } = props;
  if (state.load === "loading") {
    return (
      <p aria-busy="true" className="text-sm text-muted" role="status">
        {part === "instructions" ? "Loading instructions…" : "Loading usage…"}
      </p>
    );
  }
  if (state.load === "failed") {
    return (
      <div className="space-y-3" data-bot-settings-load-error="">
        <p className="text-sm text-foreground" role="alert">
          {botSettingsLoadErrorCopy(state.loadError ?? "server", botName)}
        </p>
        <Button className="ui-button min-h-9 text-sm" onClick={onReload} type="button">
          Try again
        </Button>
      </div>
    );
  }
  if (part === "instructions") return <BotInstructionsForm {...props} />;
  return state.usage ? (
    <BotUsageBlock botName={botName} spend={state.spend} usage={state.usage} />
  ) : null;
}

function BotInstructionsForm({
  archived,
  botName,
  onCancel,
  onChange,
  onReload,
  onSave,
  state,
}: BotSettingsPanelProps) {
  const id = useId();
  const dirty = botSettingsDirty(state);
  const counter = botInstructionsCounter(state.draft);
  const problem = botInstructionsProblem(state.draft);
  const describedBy = [`${id}-purpose`, problem || state.saveError ? `${id}-problem` : null]
    .filter(Boolean)
    .join(" ");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || problem || state.saving || archived) return;
    onSave();
  }

  return (
    <form className="space-y-3" data-bot-instructions-form="" noValidate onSubmit={submit}>
      <div className="space-y-1.5">
        <label className="ui-label block text-foreground" htmlFor={`${id}-text`}>
          Instructions
        </label>
        <p className="text-sm leading-6 text-muted" id={`${id}-purpose`}>
          Tell {botName} how to answer you: tone, format, or what to watch for. They apply from your
          next message. They can’t give {botName} more access than you have, and it still asks
          before acting, with a card you confirm.
        </p>
      </div>
      <textarea
        aria-describedby={describedBy}
        aria-invalid={problem ? true : undefined}
        className="ui-textarea w-full resize-y text-sm"
        disabled={state.saving}
        id={`${id}-text`}
        onChange={(event) => onChange(event.target.value)}
        placeholder={
          archived
            ? undefined
            : "For example: Answer in short bullet points. Flag failing checks first."
        }
        readOnly={archived}
        // Rows, not a min-height class: the phone-width target rule overrides min-height.
        rows={7}
        value={state.draft}
      />
      <div className="flex min-h-5 flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 text-sm" id={`${id}-problem`}>
          {problem ? (
            <p className="text-danger">{botInstructionsProblemCopy(problem, state.draft)}</p>
          ) : state.saveError ? (
            <p className="text-danger" role="alert">
              {botSettingsSaveErrorCopy(state.saveError, botName)}
            </p>
          ) : state.justSaved && !dirty ? (
            <p className="text-muted" data-bot-instructions-saved="" role="status">
              Saved. {botName} uses these from your next message.
            </p>
          ) : archived ? (
            <p className="text-muted">{botName} is archived, so its instructions can’t change.</p>
          ) : null}
        </div>
        {counter ? (
          <p
            className={cn(
              "shrink-0 text-xs tabular-nums",
              counter.over ? "text-danger" : "text-muted",
            )}
            data-bot-instructions-counter=""
          >
            <span className="sr-only">Characters used: </span>
            {counter.text}
          </p>
        ) : null}
      </div>
      {archived ? null : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {state.saveError === "stale" ? (
            <Button className="ui-button min-h-9 text-sm" onClick={onReload} type="button">
              Load saved version
            </Button>
          ) : null}
          <Button
            className="ui-button min-h-9 text-sm"
            disabled={!dirty || state.saving}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </Button>
          <Button
            aria-disabled={problem ? true : undefined}
            className="ui-button-primary min-h-9 text-sm"
            disabled={!dirty || state.saving}
            type="submit"
          >
            <ActionButtonLabel idle="Save" pending={state.saving} pendingLabel="Saving…" />
          </Button>
        </div>
      )}
      <p className="sr-only">
        At most {BOT_INSTRUCTIONS_MAX_CHARACTERS.toLocaleString("en-US")} characters.
      </p>
    </form>
  );
}

export function BotUsageBlock({
  botName,
  spend = null,
  usage,
}: {
  botName: string;
  spend?: BotMemberSpend | null;
  usage: BotUsageSummary;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-3" data-bot-usage="">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground" id={headingId}>
          Usage
        </h3>
        <p className="text-sm leading-6 text-muted">
          What {botName} used, paid from this workspace’s OpenRouter key.
        </p>
      </div>
      {spend ? <BotSpendAllowance spend={spend} /> : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(12rem,100%),1fr))] gap-3">
        {usage.windows.map((window) => (
          <BotUsageWindowView key={window.window} window={window} />
        ))}
      </div>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted">Model of the newest answer</dt>
        <dd className="min-w-0 font-mono text-xs leading-5 [overflow-wrap:anywhere]">
          {usage.latestAnswer?.model ?? (usage.latestAnswer ? "Not recorded" : "No answer yet")}
        </dd>
        {usage.activeTurns > 0 ? (
          <>
            <dt className="text-muted">In progress</dt>
            <dd>
              {usage.activeTurns === 1
                ? "1 reply, not counted until it finishes"
                : `${usage.activeTurns} replies, not counted until they finish`}
            </dd>
          </>
        ) : null}
      </dl>
      <p className="text-xs leading-5 text-muted">
        As of <TimeDisplay initialNow={usage.asOf} value={usage.asOf} />. Replies count in the
        window they finished in; tokens and cost count every model call in the window it started in,
        including calls of an attempt that lost its lease and was picked up again. “Not recorded”
        means the provider didn’t report it, not zero, and a call whose cost wasn’t recorded can’t
        count toward a dollar limit.
      </p>
    </section>
  );
}

function BotUsageWindowView({ window }: { window: BotUsageWindow }) {
  const headingId = useId();
  const rows = [
    ["Tokens in", botUsageCell(window.inputTokens, formatBotTokens)],
    ["Tokens out", botUsageCell(window.outputTokens, formatBotTokens)],
    ["Cost", botUsageCell(window.costUsd, formatBotCost)],
  ] as const;
  const shared = botUsageWindowCoverage(window);
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-content border border-border p-3"
      data-bot-usage-window={window.window}
    >
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted" id={headingId}>
        {BOT_USAGE_WINDOW_LABEL[window.window]}
      </h4>
      <p className="mt-1 text-sm text-foreground">{botUsageRepliesSummary(window.turns)}</p>
      <p className="text-xs text-muted" data-bot-usage-calls="">
        {window.modelCalls === 1
          ? "1 model call"
          : `${window.modelCalls.toLocaleString("en-US")} model calls`}
      </p>
      <dl className="mt-2 space-y-1.5 text-sm">
        {rows.map(([label, cell]) => (
          <div key={label}>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="whitespace-nowrap text-muted">{label}</dt>
              <dd
                className={cn(
                  "text-right tabular-nums",
                  cell.value === "Not recorded" ? "text-xs text-muted italic" : "text-foreground",
                )}
              >
                {cell.value}
              </dd>
            </div>
            {cell.coverage && !shared ? (
              <p className="text-right text-xs text-muted">{cell.coverage}</p>
            ) : null}
          </div>
        ))}
      </dl>
      {shared ? <p className="mt-2 text-xs leading-5 text-muted">{shared}</p> : null}
    </section>
  );
}
