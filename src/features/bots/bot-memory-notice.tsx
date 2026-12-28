"use client";

import { useEffect, useRef } from "react";

import { Spinner } from "@/components/shared/spinner";
import { TimeDisplay } from "@/components/shared/time-display";
import { Button } from "@/components/ui/button";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import type { BotMemoryNotice } from "@/lib/bots/message-payload";
import { cn } from "@/lib/utils";

import { botMemoryErrorCopy } from "./bot-memory-contracts";
import type { BotNoteLocal } from "./bot-thread-state";

/**
 * Where a saved note stands for its Forget control: still remembered (with
 * this tab's request, if any), forgotten (a forgotten notice for it is
 * loaded), or gone (the route said it was already gone).
 */
export type BotSavedNoteState =
  | { phase: "remembered"; local: Exclude<BotNoteLocal, { phase: "gone" }> | null }
  | { phase: "forgotten" }
  | { phase: "gone" };

export function botSavedNoteState(
  noteId: string,
  forgotten: ReadonlySet<string>,
  local: BotNoteLocal | undefined,
): BotSavedNoteState {
  if (forgotten.has(noteId)) return { phase: "forgotten" };
  if (local?.phase === "gone") return { phase: "gone" };
  return { phase: "remembered", local: local ?? null };
}

function memoryLabel(memory: BotMemoryNotice, botName: string) {
  if (memory.change === "saved") return "Saved to memory";
  if (memory.by === "member") return "You removed a note";
  if (memory.by === "wallie") return `${botName} forgot a note`;
  return "Note forgotten";
}

/** What a screen reader hears when a memory notice arrives. */
export function botMemoryAnnouncement(memory: BotMemoryNotice, botName: string) {
  return memory.change === "saved"
    ? `${botName} saved to memory: ${memory.note}`
    : `${memoryLabel(memory, botName)}: ${memory.note}`;
}

/**
 * A note saved to or forgotten from the bot's memory. The note is plain text
 * (never Markdown or HTML). A saved note offers Forget, which deletes the note
 * through the member's own route; once it is gone the notice says so and the
 * control goes away.
 */
export function BotMemoryNoticeView({
  botName,
  createdAt,
  initialNow,
  memory,
  onForget,
  saved,
}: {
  botName: string;
  createdAt: string;
  initialNow: string;
  memory: BotMemoryNotice;
  /** Forget on a saved note; no control without it. */
  onForget?: (noteId: string) => void;
  /** Where the note stands now; only read for a saved note. */
  saved: BotSavedNoteState;
}) {
  const { announce } = useOptionalLiveRegion();
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const buttonHadFocusRef = useRef(false);
  const isSaved = memory.change === "saved";
  const phase = isSaved
    ? saved.phase === "remembered"
      ? (saved.local?.phase ?? "idle")
      : saved.phase
    : "notice";
  const error =
    saved.phase === "remembered" && saved.local?.phase === "failed" ? saved.local.error : null;
  const previousPhaseRef = useRef(phase);

  useEffect(() => {
    const previous = previousPhaseRef.current;
    previousPhaseRef.current = phase;
    if (previous === phase || !isSaved) return;
    if (phase === "forgotten" || phase === "gone") {
      if (previous === "forgetting") announce(`${botName} forgot: ${memory.note}`);
      if (buttonHadFocusRef.current) statusRef.current?.focus();
    } else if (phase === "failed" && error) {
      announce(`Couldn’t forget the note. ${botMemoryErrorCopy(error)}`);
    }
  }, [announce, botName, error, isSaved, memory.note, phase]);

  const gone = phase === "forgotten" || phase === "gone";
  const forgetting = phase === "forgetting";
  return (
    <div
      className="rounded-content border border-(--panel-edge) bg-panel px-3 py-2.5 text-sm"
      data-bot-memory={memory.change}
      data-bot-memory-state={phase}
    >
      <p className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full",
            isSaved && !gone ? "bg-accent" : "bg-border-strong",
          )}
        />
        <span className="font-medium text-foreground">{memoryLabel(memory, botName)}</span>
        <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={createdAt} />
      </p>
      <p
        className={cn(
          "whitespace-pre-wrap [overflow-wrap:anywhere]",
          isSaved && !gone ? "text-foreground" : "text-muted",
          isSaved && gone && "line-through decoration-1",
        )}
      >
        {memory.note}
      </p>
      {isSaved && gone ? (
        <p className="mt-1 text-xs text-muted outline-none" ref={statusRef} tabIndex={-1}>
          {phase === "gone"
            ? `Already forgotten. ${botName} no longer remembers this.`
            : `Forgotten. ${botName} no longer remembers this.`}
        </p>
      ) : null}
      {isSaved && !gone && onForget ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            aria-label={forgetting ? undefined : `Forget “${memory.note}”`}
            className="ui-button inline-flex min-h-9 items-center gap-2 text-xs"
            disabled={forgetting}
            onBlur={() => {
              buttonHadFocusRef.current = false;
            }}
            onClick={() => onForget(memory.noteId)}
            onFocus={() => {
              buttonHadFocusRef.current = true;
            }}
            type="button"
          >
            {forgetting ? <Spinner /> : null}
            {forgetting ? "Forgetting…" : error ? "Try again" : "Forget"}
          </Button>
          {error ? (
            <p className="text-xs text-foreground" role="alert">
              Couldn’t forget the note. {botMemoryErrorCopy(error)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
