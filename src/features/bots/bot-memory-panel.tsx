"use client";

import { useEffect, useId, useRef } from "react";

import { Spinner } from "@/components/shared/spinner";
import { TimeDisplay } from "@/components/shared/time-display";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { botNotesErrorCopy, type BotNoteView } from "./bot-memory-contracts";
import type { BotMemoryState, BotNoteDeleteLocal } from "./bot-memory-state";

export type BotMemoryPanelProps = {
  botName: string;
  className?: string;
  /** The time the list was read at, so the first render matches the server's clock. */
  initialNow: string;
  onAskDelete: (noteId: string) => void;
  onCancelDelete: (noteId: string) => void;
  onConfirmDelete: (noteId: string) => void;
  onReload: () => void;
  state: BotMemoryState;
};

function loadErrorCopy(state: BotMemoryState, botName: string) {
  return state.loadError === "not_found"
    ? `${botName}’s memory isn’t available.`
    : `Couldn’t load ${botName}’s notes. ${botNotesErrorCopy(state.loadError ?? "server")}`;
}

/**
 * The Memory section of the bot's settings: the notes it saved when its owner
 * asked it to remember something, newest first, each with a delete that asks
 * first. Pure: the section owns the requests. Note text is plain text, never
 * Markdown or HTML.
 */
export function BotMemoryPanel(props: BotMemoryPanelProps) {
  const { botName, className, onReload, state } = props;
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const count = state.notes.length;
  const previousCountRef = useRef(count);
  useEffect(() => {
    // A deleted note's row goes away: keep focus in the section.
    const previous = previousCountRef.current;
    previousCountRef.current = count;
    if (count < previous && !document.activeElement?.closest("[data-bot-note]")) {
      headingRef.current?.focus();
    }
  }, [count]);

  return (
    <section
      aria-labelledby={headingId}
      className={cn("space-y-3", className)}
      data-bot-memory-section=""
    >
      <div className="space-y-1">
        <h3
          className="text-sm font-semibold text-foreground outline-none"
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
        >
          Memory
        </h3>
        <p className="text-sm leading-6 text-muted">
          Notes {botName} saved when you asked it to remember something. {botName} reads them before
          every reply; they never give it more access. Ask {botName} to forget one, or delete it
          here.
        </p>
      </div>
      {state.load === "loading" ? (
        <p aria-busy="true" className="text-sm text-muted" role="status">
          Loading notes…
        </p>
      ) : state.load === "failed" ? (
        <div className="space-y-3" data-bot-memory-load-error="">
          <p className="text-sm text-foreground" role="alert">
            {loadErrorCopy(state, botName)}
          </p>
          {state.loadError === "not_found" ? null : (
            <Button className="ui-button min-h-9 text-sm" onClick={onReload} type="button">
              Try again
            </Button>
          )}
        </div>
      ) : count === 0 ? (
        <p
          className="rounded-content border border-border bg-control-muted px-3 py-3 text-sm text-muted"
          data-bot-memory-empty=""
        >
          No notes yet. Ask {botName} to “remember that …” and the note shows up here.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted" data-bot-memory-count="">
            {count} of {state.limit} notes
            {count >= state.limit
              ? `. Memory is full: delete a note so ${botName} can save new ones.`
              : ""}
          </p>
          <ul className="divide-y divide-border rounded-content border border-border">
            {state.notes.map((note) => (
              <BotNoteRow
                key={note.id}
                local={state.deletes[note.id] ?? null}
                note={note}
                {...props}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function BotNoteRow({
  initialNow,
  local,
  note,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
}: BotMemoryPanelProps & { local: BotNoteDeleteLocal | null; note: BotNoteView }) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const deleteRef = useRef<HTMLButtonElement | null>(null);
  const phase = local?.phase ?? "idle";
  const previousPhaseRef = useRef(phase);
  useEffect(() => {
    const previous = previousPhaseRef.current;
    previousPhaseRef.current = phase;
    if (phase === "confirming" && previous !== "confirming") confirmRef.current?.focus();
    if (phase === "idle" && previous === "confirming") deleteRef.current?.focus();
  }, [phase]);

  return (
    <li className="space-y-2 px-3 py-2.5" data-bot-note={phase}>
      <p className="text-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
        {note.text}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted">
        <span>
          Saved <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={note.savedAt} />
        </span>
        {phase === "confirming" ? (
          <span className="flex flex-wrap items-center gap-2" role="group">
            <span className="text-foreground">Delete this note?</span>
            <Button
              className="ui-button-danger min-h-9 text-xs"
              onClick={() => onConfirmDelete(note.id)}
              ref={confirmRef}
              type="button"
            >
              Delete
            </Button>
            <Button
              className="ui-button min-h-9 text-xs"
              onClick={() => onCancelDelete(note.id)}
              type="button"
            >
              Keep
            </Button>
          </span>
        ) : phase === "deleting" ? (
          <span className="inline-flex min-h-9 items-center gap-2" role="status">
            <Spinner />
            Deleting…
          </span>
        ) : (
          <Button
            aria-label={`${phase === "failed" ? "Try deleting" : "Delete"} the note “${note.text}”`}
            className="ui-button min-h-9 text-xs"
            onClick={() => (phase === "failed" ? onConfirmDelete(note.id) : onAskDelete(note.id))}
            ref={deleteRef}
            type="button"
          >
            {phase === "failed" ? "Try again" : "Delete"}
          </Button>
        )}
      </div>
      {local?.phase === "failed" ? (
        <p className="text-xs text-foreground" role="alert">
          Couldn’t delete the note. {botNotesErrorCopy(local.error)}
        </p>
      ) : null}
    </li>
  );
}
