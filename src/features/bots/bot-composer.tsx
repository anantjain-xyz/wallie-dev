"use client";

import { useLayoutEffect, type FormEvent, type KeyboardEvent, type RefObject } from "react";

import { Spinner } from "@/components/shared/spinner";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { DictationButton } from "@/features/dictation/dictation-button";
import { cn } from "@/lib/utils";

import { BOT_MESSAGE_MAX_CHARACTERS } from "./bot-thread-contracts";
import { blankBotMessage } from "./bot-thread-state";

const COUNTER_FROM = BOT_MESSAGE_MAX_CHARACTERS - 1_000;

/** Browsers without `field-sizing` grow the textarea here, up to 30% of the viewport. */
function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const textarea = ref.current;
    if (!textarea || typeof CSS === "undefined" || CSS.supports?.("field-sizing", "content")) {
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight + 2, window.innerHeight * 0.3)}px`;
  }, [ref, value]);
}

function SendIcon() {
  return (
    <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 16 16">
      <path
        d="M8 13V3.5m0 0L4 7.5m4-4 4 4"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg aria-hidden="true" className="size-4" viewBox="0 0 16 16">
      <rect fill="currentColor" height="7" rx="1" width="7" x="4.5" y="4.5" />
    </svg>
  );
}

export type BotComposerStop = {
  /** A reply is in progress and Stop applies to it. */
  offered: boolean;
  /** Stop was pressed and the route has not answered. */
  pending: boolean;
  /** Why the last Stop did not go through, in plain words. */
  error: string | null;
  onStop: () => void;
};

/**
 * The message box: a textarea that grows with its text, dictation, the
 * keyboard hints as keycaps while it has focus, and one button that sends,
 * or stops the reply in progress while there is nothing to send. Esc stops
 * too. Errors and notes about sending sit under it, never in a toast.
 */
export function BotComposer({
  botName,
  counterId,
  describedBy,
  dictationBusy,
  disabled,
  draft,
  error,
  errorId,
  hintId,
  length,
  onDictationBusyChange,
  onDictationTranscript,
  onDraftChange,
  onSubmit,
  sendable,
  stop,
  textareaRef,
}: {
  botName: string;
  counterId: string;
  describedBy: string;
  dictationBusy: boolean;
  disabled: boolean;
  draft: string;
  error: string | null;
  errorId: string;
  hintId: string;
  length: number;
  onDictationBusyChange: (busy: boolean) => void;
  onDictationTranscript: (transcript: string) => void;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  sendable: boolean;
  stop: BotComposerStop;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  useAutosize(textareaRef, draft);
  const overLimit = length > BOT_MESSAGE_MAX_CHARACTERS;
  // Stop takes the button only while there is nothing to send, by the same
  // test Enter sends by: the button and the key never disagree about a draft.
  const showStop = (stop.offered || stop.pending) && blankBotMessage(draft);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (showStop) {
      if (!stop.pending) stop.onStop();
      return;
    }
    onSubmit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape" && stop.offered && !event.nativeEvent.isComposing) {
      event.preventDefault();
      stop.onStop();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onSubmit();
  }

  return (
    <form aria-label={`Message ${botName}`} onSubmit={handleSubmit}>
      <div className="ui-composer group/composer">
        <textarea
          aria-describedby={describedBy || undefined}
          aria-invalid={overLimit || Boolean(error)}
          aria-label={`Message ${botName}`}
          autoComplete="off"
          className="max-h-[30dvh] min-h-10 resize-none pt-3 pb-1 text-[15px] leading-6 [field-sizing:content] max-sm:text-base"
          disabled={disabled}
          enterKeyHint="send"
          name="message"
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={disabled ? undefined : `Message ${botName}`}
          ref={textareaRef}
          rows={1}
          value={draft}
        />
        <div className="flex items-center gap-1 px-1.5 pb-1.5">
          <DictationButton
            disabled={disabled}
            onBusyChange={onDictationBusyChange}
            onTranscript={onDictationTranscript}
          />
          <span className="flex-1" />
          {disabled ? null : (
            <>
              <p className="sr-only" id={hintId}>
                Enter to send, Shift+Enter for a new line.
                {stop.offered ? " Escape stops the reply." : ""}
              </p>
              {/* Shown while the box has focus; only its opacity changes, so nothing moves. */}
              <span
                aria-hidden="true"
                className="me-2 hidden items-center gap-1 text-xs whitespace-nowrap text-muted opacity-0 transition-opacity duration-150 group-focus-within/composer:opacity-100 sm:inline-flex pointer-coarse:hidden"
                data-bot-composer-hint=""
              >
                <ShortcutHint alwaysVisible keys={["Enter"]} />
                send
                <span className="mx-1 opacity-60">·</span>
                <ShortcutHint alwaysVisible keys={["Shift", "Enter"]} />
                new line
              </span>
            </>
          )}
          {length >= COUNTER_FROM ? (
            <p
              className={cn("me-2 text-xs tabular-nums", overLimit ? "text-danger" : "text-muted")}
              id={counterId}
            >
              {length.toLocaleString("en-US")} /{" "}
              {BOT_MESSAGE_MAX_CHARACTERS.toLocaleString("en-US")}
            </p>
          ) : null}
          {showStop ? (
            <button
              aria-disabled={stop.pending || undefined}
              aria-keyshortcuts="Escape"
              aria-label={stop.pending ? "Stopping the reply" : "Stop replying"}
              className={cn(
                "ui-button-primary size-8 shrink-0 p-0",
                stop.pending && "cursor-progress opacity-60",
              )}
              data-bot-send="stop"
              type="submit"
            >
              {stop.pending ? <Spinner /> : <StopIcon />}
            </button>
          ) : (
            <button
              aria-label="Send message"
              className="ui-button-primary size-8 shrink-0 p-0 disabled:opacity-35"
              data-bot-send="send"
              disabled={disabled || dictationBusy || !sendable}
              type="submit"
            >
              <SendIcon />
            </button>
          )}
        </div>
      </div>
      {error ? (
        <p className="mt-2 text-xs text-danger" id={errorId} role="alert">
          {error}
        </p>
      ) : overLimit ? (
        <p className="mt-2 text-xs text-danger" role="alert">
          {`Messages can be up to ${BOT_MESSAGE_MAX_CHARACTERS.toLocaleString("en-US")} characters. Shorten this one by ${(length - BOT_MESSAGE_MAX_CHARACTERS).toLocaleString("en-US")}.`}
        </p>
      ) : null}
      {stop.error ? (
        <p className="mt-2 text-xs text-danger" data-bot-stop-error="" role="alert">
          {stop.error}
        </p>
      ) : null}
    </form>
  );
}
