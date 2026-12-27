"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { ImagePlusIcon } from "@/components/shared/icons/image-plus-icon";
import { Spinner } from "@/components/shared/spinner";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { DictationButton } from "@/features/dictation/dictation-button";
import { BOT_MESSAGE_IMAGE_ACCEPT, BOT_MESSAGE_MAX_IMAGES } from "@/lib/bots/image-contracts";
import { extractDroppedFiles, hasDraggedFiles } from "@/lib/files/dropped-files";
import { cn } from "@/lib/utils";

import { pastedImageFiles, type BotImageDraft } from "./bot-image-drafts";

import { BOT_MESSAGE_MAX_CHARACTERS } from "./bot-thread-contracts";
import { blankBotMessage } from "./bot-thread-state";

/** From this length on, the composer shows its character counter. */
export const BOT_COMPOSER_COUNTER_FROM = BOT_MESSAGE_MAX_CHARACTERS - 1_000;

/** Browsers without `field-sizing` grow the textarea here, up to `maxPx` or 30% of the viewport. */
export function useAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxPx?: number,
) {
  useLayoutEffect(() => {
    const textarea = ref.current;
    if (!textarea || typeof CSS === "undefined" || CSS.supports?.("field-sizing", "content")) {
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight + 2, maxPx ?? window.innerHeight * 0.3)}px`;
  }, [maxPx, ref, value]);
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

/** Images in the composer; without it the composer takes text only. */
export type BotComposerImages = {
  drafts: BotImageDraft[];
  /** Why the last files were refused, or a send problem with images; shown under the composer. */
  error: string | null;
  /** Why Send waits on the images (for example, text is still needed). */
  hint: string | null;
  onFiles: (files: File[]) => void;
  onRemove: (clientId: string) => void;
  onRetry: (clientId: string) => void;
};

function imageStatusText(drafts: readonly BotImageDraft[]) {
  if (drafts.length === 0) return "";
  const uploading = drafts.filter((draft) => draft.status === "uploading").length;
  const failed = drafts.filter((draft) => draft.status === "error");
  const ready = drafts.length - uploading - failed.length;
  const parts = [
    uploading ? `Uploading ${uploading} ${uploading === 1 ? "image" : "images"}.` : "",
    ready ? `${ready} ${ready === 1 ? "image" : "images"} attached.` : "",
    ...failed.map((draft) => `${draft.fileName} did not upload.`),
  ];
  return parts.filter(Boolean).join(" ");
}

/** The composer's images as 48px thumbnails, each with Remove (and Retry when it failed). */
function BotComposerThumbnails({
  disabled,
  images,
}: {
  disabled: boolean;
  images: BotComposerImages;
}) {
  if (images.drafts.length === 0) return null;
  return (
    <ul aria-label="Attached images" className="flex flex-wrap gap-2 px-3 pt-3" data-bot-images="">
      {images.drafts.map((draft) => (
        <li className="flex items-center gap-1" data-bot-image={draft.status} key={draft.clientId}>
          <span
            className={cn(
              "relative block size-12 shrink-0 overflow-hidden rounded-content border bg-control-muted",
              draft.status === "error" ? "border-danger" : "border-border",
            )}
          >
            {/* An object URL of the member's own file: next/image cannot optimise it. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              alt={`Preview of ${draft.fileName}`}
              className={cn("size-full object-cover", draft.status === "uploading" && "opacity-50")}
              height={48}
              src={draft.previewUrl}
              width={48}
            />
            {draft.status === "uploading" ? (
              <span className="absolute inset-0 grid place-items-center">
                <Spinner label={`Uploading ${draft.fileName}`} />
              </span>
            ) : null}
          </span>
          <span className="flex flex-col gap-0.5">
            {draft.status === "error" ? (
              <button
                aria-label={`Retry ${draft.fileName}`}
                className="ui-composer-action min-h-6 px-1.5 py-0.5"
                disabled={disabled}
                onClick={() => images.onRetry(draft.clientId)}
                type="button"
              >
                Retry
              </button>
            ) : null}
            <button
              aria-label={`Remove ${draft.fileName}`}
              className="ui-composer-action min-h-6 px-1.5 py-0.5"
              disabled={disabled}
              onClick={() => images.onRemove(draft.clientId)}
              type="button"
            >
              <svg aria-hidden="true" className="size-3" fill="none" viewBox="0 0 12 12">
                <path
                  d="M3 3l6 6M9 3l-6 6"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeWidth="1.4"
                />
              </svg>
            </button>
          </span>
        </li>
      ))}
    </ul>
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
  images,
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
  images?: BotComposerImages;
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const canAttach = Boolean(images) && !disabled;
  const atImageLimit = (images?.drafts.length ?? 0) >= BOT_MESSAGE_MAX_IMAGES;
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

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!canAttach) return;
    const files = pastedImageFiles(event.clipboardData);
    // Text pastes as before; only a paste that carries images becomes attachments.
    if (files.length === 0) return;
    event.preventDefault();
    images!.onFiles(files);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!canAttach || !hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!canAttach || !hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDragging(false);
    const files = extractDroppedFiles(event.dataTransfer);
    if (files.length) images!.onFiles(files);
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
      <div
        className={cn(
          "ui-composer group/composer",
          dragging && "border-primary ring-2 ring-primary/40",
        )}
        data-bot-drop={dragging ? "active" : undefined}
        onDragEnter={handleDragOver}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {images ? <BotComposerThumbnails disabled={disabled} images={images} /> : null}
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
          onPaste={handlePaste}
          placeholder={disabled ? undefined : `Message ${botName}`}
          ref={textareaRef}
          rows={1}
          value={draft}
        />
        <div className="flex items-center gap-1 px-1.5 pb-1.5">
          {images ? (
            <>
              <button
                aria-label={
                  atImageLimit
                    ? `Attach images (up to ${BOT_MESSAGE_MAX_IMAGES} per message)`
                    : "Attach images"
                }
                className="ui-composer-action ui-touch-target"
                data-bot-attach=""
                disabled={!canAttach || atImageLimit}
                onClick={() => fileInputRef.current?.click()}
                type="button"
              >
                <ImagePlusIcon />
                <span className="max-sm:sr-only">Image</span>
              </button>
              <input
                accept={BOT_MESSAGE_IMAGE_ACCEPT}
                aria-hidden="true"
                className="hidden"
                disabled={!canAttach || atImageLimit}
                multiple
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  if (files.length) images.onFiles(files);
                }}
                ref={fileInputRef}
                tabIndex={-1}
                type="file"
              />
              <span aria-live="polite" className="sr-only" data-bot-image-status="">
                {imageStatusText(images.drafts)}
              </span>
            </>
          ) : null}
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
          {length >= BOT_COMPOSER_COUNTER_FROM ? (
            <p
              className={cn("me-2 text-xs tabular-nums", overLimit ? "text-danger" : "text-muted")}
              id={counterId}
            >
              {length.toLocaleString("en-US")} /{" "}
              {BOT_MESSAGE_MAX_CHARACTERS.toLocaleString("en-US")}
            </p>
          ) : null}
          {showStop ? (
            <Button
              aria-disabled={stop.pending || undefined}
              aria-keyshortcuts="Escape"
              aria-label={stop.pending ? "Stopping the reply" : "Stop replying"}
              className={cn(
                "ui-button-primary size-8 shrink-0 p-0",
                stop.pending && "cursor-progress",
              )}
              data-bot-send="stop"
              type="submit"
            >
              {stop.pending ? <Spinner /> : <StopIcon />}
            </Button>
          ) : (
            <Button
              aria-label="Send message"
              className="ui-button-primary size-8 shrink-0 p-0"
              data-bot-send="send"
              disabled={disabled || dictationBusy || !sendable}
              type="submit"
            >
              <SendIcon />
            </Button>
          )}
        </div>
      </div>
      {images?.error ? (
        <p className="mt-2 text-xs text-danger" data-bot-image-error="" role="alert">
          {images.error}
        </p>
      ) : null}
      {images?.hint && !images.error ? (
        <p className="mt-2 text-xs text-muted" data-bot-image-hint="">
          {images.hint}
        </p>
      ) : null}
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
