// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BotChatView } from "./bot-chat-view";
import {
  botMemoryErrorFromResponse,
  botNoteApiPath,
  botNotesApiPath,
} from "./bot-memory-contracts";
import { BotMemoryPanel } from "./bot-memory-panel";
import {
  botMemoryReducer,
  initialBotMemoryState,
  type BotMemoryAction,
  type BotMemoryState,
} from "./bot-memory-state";
import type { BotThreadMessage, BotTurnView } from "./bot-thread-contracts";
import {
  botForgottenNoteIds,
  botThreadReducer,
  buildBotThreadRows,
  initialBotThreadState,
  type BotThreadAction,
  type BotThreadState,
} from "./bot-thread-state";

afterEach(cleanup);

const bot = {
  id: "bot",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
} as const;
const noteId = "0000000a-0000-4000-8000-000000000001";
const otherNoteId = "0000000a-0000-4000-8000-000000000002";
const NOTE = "Prefers <b>short</b> answers **in bullets**";

const user: BotThreadMessage = {
  id: "m1",
  sequence: 1,
  requestId: "r1",
  turnId: "t1",
  createdAt: "2026-12-19T10:00:00.000Z",
  view: "user",
  text: "Remember that I prefer short answers",
};
const saved = (sequence = 2, id = noteId, note = NOTE): BotThreadMessage => ({
  id: `m${sequence}`,
  sequence,
  requestId: `r${sequence}`,
  turnId: "t1",
  createdAt: "2026-12-19T10:00:05.000Z",
  view: "memory",
  memory: { change: "saved", noteId: id, note, by: null },
});
const forgotten = (
  sequence: number,
  by: "wallie" | "member",
  id = noteId,
  note = NOTE,
): BotThreadMessage => ({
  id: `m${sequence}`,
  sequence,
  requestId: `r${sequence}`,
  turnId: by === "wallie" ? "t2" : null,
  createdAt: "2026-12-19T10:05:00.000Z",
  view: "memory",
  memory: { change: "forgotten", noteId: id, note, by },
});

function thread(
  messages: BotThreadMessage[],
  actions: BotThreadAction[] = [],
  turns: BotTurnView[] = [],
) {
  return actions.reduce(
    botThreadReducer,
    initialBotThreadState({ bot, messages, turns, hasOlder: false, hasMoreNewer: false }),
  );
}

function renderThread(state: BotThreadState, onForgetNote?: (noteId: string) => void) {
  render(
    <BotChatView
      canManageWorkspace
      initialNow="2026-12-19T10:00:00.000Z"
      olderStatus="idle"
      onConfirmCard={vi.fn()}
      onDismissCard={vi.fn()}
      onDismissPending={vi.fn()}
      onForgetNote={onForgetNote}
      onLoadOlder={vi.fn()}
      onRetryCardRecord={vi.fn()}
      onSend={vi.fn()}
      state={state}
      workspaceSlug="acme"
    />,
  );
}

const notice = (change = "saved") =>
  document.querySelector(`[data-bot-memory="${change}"]`) as HTMLElement;

describe("memory notices in the thread", () => {
  it("shows a saved note as plain text with Forget", () => {
    const onForget = vi.fn();
    renderThread(thread([user, saved()]), onForget);
    const row = notice();
    expect(within(row).getByText("Saved to memory")).toBeInTheDocument();
    // Plain text: no Markdown or HTML is rendered.
    expect(within(row).getByText(NOTE)).toBeInTheDocument();
    expect(row.querySelector("b, strong")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: `Forget “${NOTE}”` }));
    expect(onForget).toHaveBeenCalledWith(noteId);
  });

  it("offers no Forget without a handler or once the bot is unreachable", () => {
    renderThread(thread([user, saved()]));
    expect(within(notice()).queryByRole("button")).toBeNull();
    cleanup();
    renderThread(thread([user, saved()], [{ type: "unavailable" }]), vi.fn());
    expect(within(notice()).queryByRole("button")).toBeNull();
  });

  it("keeps Forget on an archived bot", () => {
    const archived = { ...thread([user, saved()]), bot: { ...bot, status: "archived" as const } };
    renderThread(archived, vi.fn());
    expect(within(notice()).getByRole("button", { name: /Forget/u })).toBeEnabled();
  });

  it("disables Forget while forgetting, then offers Try again with the reason", () => {
    renderThread(
      thread([user, saved()], [{ type: "note-local", noteId, local: { phase: "forgetting" } }]),
      vi.fn(),
    );
    expect(within(notice()).getByRole("button", { name: /Forgetting/u })).toBeDisabled();
    expect(notice()).toHaveAttribute("data-bot-memory-state", "forgetting");
    cleanup();
    const onForget = vi.fn();
    renderThread(
      thread(
        [user, saved()],
        [{ type: "note-local", noteId, local: { phase: "failed", error: "network" } }],
      ),
      onForget,
    );
    expect(within(notice()).getByRole("alert")).toHaveTextContent(/Couldn’t forget the note/u);
    fireEvent.click(within(notice()).getByRole("button", { name: /Forget/u }));
    expect(onForget).toHaveBeenCalledWith(noteId);
  });

  it("strikes the note and drops Forget once a forgotten notice for it is loaded", () => {
    renderThread(thread([user, saved(), forgotten(3, "member")]), vi.fn());
    const row = notice();
    expect(row).toHaveAttribute("data-bot-memory-state", "forgotten");
    expect(within(row).queryByRole("button")).toBeNull();
    expect(within(row).getByText(/Forgotten\. Wallie no longer remembers this/u)).toBeVisible();
    expect(within(notice("forgotten")).getByText("You removed a note")).toBeInTheDocument();
  });

  it("names who forgot a note", () => {
    renderThread(thread([user, saved(), forgotten(3, "wallie")]), vi.fn());
    expect(within(notice("forgotten")).getByText("Wallie forgot a note")).toBeInTheDocument();
    expect(within(notice("forgotten")).getByText(NOTE)).toBeInTheDocument();
  });

  it("says a note was already gone when the route found nothing to delete", () => {
    renderThread(
      thread([user, saved()], [{ type: "note-forgotten", noteId, message: null }]),
      vi.fn(),
    );
    expect(notice()).toHaveAttribute("data-bot-memory-state", "gone");
    expect(within(notice()).getByText(/Already forgotten/u)).toBeInTheDocument();
  });

  it("keeps each note's Forget separate", () => {
    renderThread(
      thread([
        user,
        saved(2),
        saved(3, otherNoteId, "Second"),
        forgotten(4, "member", otherNoteId, "Second"),
      ]),
      vi.fn(),
    );
    const [first, second] = document.querySelectorAll('[data-bot-memory="saved"]');
    expect(first).toHaveAttribute("data-bot-memory-state", "idle");
    expect(second).toHaveAttribute("data-bot-memory-state", "forgotten");
  });
});

describe("thread state for memory", () => {
  it("merges the delete route's notice and clears the request", () => {
    const state = thread(
      [user, saved()],
      [
        { type: "note-local", noteId, local: { phase: "forgetting" } },
        { type: "note-forgotten", noteId, message: forgotten(3, "member") },
      ],
    );
    expect(state.notes).toEqual({});
    expect(state.messages.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
    expect([...botForgottenNoteIds(state.messages)]).toEqual([noteId]);
  });

  it("clears a local state with null", () => {
    const state = thread(
      [user, saved()],
      [
        { type: "note-local", noteId, local: { phase: "forgetting" } },
        { type: "note-local", noteId, local: null },
      ],
    );
    expect(state.notes).toEqual({});
  });

  it("does not let a memory notice hide a failed turn's outcome", () => {
    const turn: BotTurnView = {
      id: "t1",
      status: "failed",
      errorCode: "provider_unavailable",
      errorDetail: null,
      queuedAt: "2026-12-19T09:59:00.000Z",
      retryOfTurnId: null,
      updatedAt: "2026-12-19T10:00:10.000Z",
    };
    const rows = buildBotThreadRows(thread([user, saved()], [], [turn]));
    expect(rows.map(({ type }) => type)).toEqual(["message", "message", "turn-outcome"]);
  });
});

describe("Memory section", () => {
  const notes = [
    { id: noteId, text: NOTE, savedAt: "2026-12-19T10:00:05.000Z" },
    { id: otherNoteId, text: "Works on billing", savedAt: "2026-12-18T10:00:05.000Z" },
  ];
  const loaded = (...actions: BotMemoryAction[]) =>
    [{ type: "loaded", payload: { notes, limit: 30 } } as BotMemoryAction, ...actions].reduce(
      botMemoryReducer,
      initialBotMemoryState,
    );

  function renderPanel(state: BotMemoryState) {
    const handlers = {
      onAskDelete: vi.fn(),
      onCancelDelete: vi.fn(),
      onConfirmDelete: vi.fn(),
      onReload: vi.fn(),
    };
    const panel = (next: BotMemoryState) => (
      <BotMemoryPanel
        botName="Wallie"
        initialNow="2026-12-20T10:00:00.000Z"
        state={next}
        {...handlers}
      />
    );
    const { rerender } = render(panel(state));
    return { ...handlers, rerender: (next: BotMemoryState) => rerender(panel(next)) };
  }

  it("shows loading, then a load failure with Try again", () => {
    renderPanel(initialBotMemoryState);
    expect(screen.getByRole("status")).toHaveTextContent("Loading notes…");
    cleanup();
    const handlers = renderPanel(
      botMemoryReducer(initialBotMemoryState, { type: "load-failed", error: "server" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/Couldn’t load Wallie’s notes/u);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(handlers.onReload).toHaveBeenCalled();
  });

  it("says when the bot is not available, without Try again", () => {
    renderPanel(
      botMemoryReducer(initialBotMemoryState, { type: "load-failed", error: "not_found" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Wallie’s memory isn’t available.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("explains an empty memory", () => {
    renderPanel(
      botMemoryReducer(initialBotMemoryState, {
        type: "loaded",
        payload: { notes: [], limit: 30 },
      }),
    );
    expect(screen.getByText(/No notes yet/u)).toBeInTheDocument();
  });

  it("lists notes newest first as plain text with a count", () => {
    renderPanel(loaded());
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent(NOTE);
    expect(items[0]!.querySelector("b, strong")).toBeNull();
    expect(items[1]).toHaveTextContent("Works on billing");
    expect(screen.getByText(/2 of 30 notes/u)).toBeInTheDocument();
  });

  it("says when memory is full", () => {
    const full = Array.from({ length: 30 }, (_, index) => ({
      id: `0000000b-0000-4000-8000-${String(index).padStart(12, "0")}`,
      text: `Note ${index}`,
      savedAt: "2026-12-19T10:00:05.000Z",
    }));
    renderPanel(
      botMemoryReducer(initialBotMemoryState, {
        type: "loaded",
        payload: { notes: full, limit: 30 },
      }),
    );
    expect(screen.getByText(/Memory is full/u)).toBeInTheDocument();
  });

  it("asks before deleting, moves focus to the confirmation, and can keep the note", () => {
    const handlers = renderPanel(loaded());
    fireEvent.click(screen.getByRole("button", { name: `Delete the note “${NOTE}”` }));
    expect(handlers.onAskDelete).toHaveBeenCalledWith(noteId);
    handlers.rerender(loaded({ type: "delete-asked", noteId }));
    const row = screen.getAllByRole("listitem")[0]!;
    expect(within(row).getByText("Delete this note?")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Delete" })).toHaveFocus();
    fireEvent.click(within(row).getByRole("button", { name: "Keep" }));
    expect(handlers.onCancelDelete).toHaveBeenCalledWith(noteId);
    fireEvent.click(within(row).getByRole("button", { name: "Delete" }));
    expect(handlers.onConfirmDelete).toHaveBeenCalledWith(noteId);
    handlers.rerender(loaded());
    expect(screen.getByRole("button", { name: `Delete the note “${NOTE}”` })).toHaveFocus();
  });

  it("shows deleting, then a failure that retries the delete", () => {
    renderPanel(loaded({ type: "delete-asked", noteId }, { type: "delete-started", noteId }));
    expect(within(screen.getAllByRole("listitem")[0]!).getByRole("status")).toHaveTextContent(
      "Deleting…",
    );
    cleanup();
    const handlers = renderPanel(
      loaded(
        { type: "delete-started", noteId },
        { type: "delete-failed", noteId, error: "rate_limited" },
      ),
    );
    const row = screen.getAllByRole("listitem")[0]!;
    expect(within(row).getByRole("alert")).toHaveTextContent(/Too many requests/u);
    fireEvent.click(within(row).getByRole("button", { name: `Try deleting the note “${NOTE}”` }));
    expect(handlers.onConfirmDelete).toHaveBeenCalledWith(noteId);
  });

  it("drops a deleted note from the list", () => {
    const state = loaded({ type: "delete-started", noteId }, { type: "delete-succeeded", noteId });
    expect(state.notes.map(({ id }) => id)).toEqual([otherNoteId]);
    expect(state.deletes).toEqual({});
  });

  it("ignores a cancel while deleting and keeps a list on a failed reload", () => {
    let state = loaded({ type: "delete-started", noteId }, { type: "delete-cancelled", noteId });
    expect(state.deletes[noteId]).toEqual({ phase: "deleting" });
    state = botMemoryReducer(state, { type: "load-failed", error: "network" });
    expect(state.load).toBe("loaded");
    expect(state.notes).toHaveLength(2);
  });
});

describe("memory contracts", () => {
  it("builds encoded paths", () => {
    expect(botNotesApiPath("a b")).toBe("/api/bots/a%20b/notes");
    expect(botNoteApiPath("bot", "n/1")).toBe("/api/bots/bot/notes/n%2F1");
  });

  it("reads error codes from the body, then the status", () => {
    expect(botMemoryErrorFromResponse(500, { code: "rate_limited" })).toBe("rate_limited");
    expect(botMemoryErrorFromResponse(500, { code: "network" })).toBe("server");
    expect(botMemoryErrorFromResponse(429, null)).toBe("rate_limited");
    expect(botMemoryErrorFromResponse(404, { code: "elsewhere" })).toBe("not_found");
    expect(botMemoryErrorFromResponse(401, null)).toBe("unauthenticated");
    expect(botMemoryErrorFromResponse(503, null)).toBe("server");
  });
});
