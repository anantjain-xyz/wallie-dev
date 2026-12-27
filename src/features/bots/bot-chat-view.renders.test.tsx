// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { testCard, testCardMessage } from "./bot-card.fixtures";
import { BotChatView } from "./bot-chat-view";
import type { BotThreadMessage, BotTurnView } from "./bot-thread-contracts";
import {
  botThreadReducer,
  initialBotThreadState,
  type BotThreadAction,
  type BotThreadState,
} from "./bot-thread-state";

/** Every render of a row, by the item or row it drew. */
const { renders } = vi.hoisted(() => ({ renders: [] as string[] }));

vi.mock("./bot-message-group", async (importOriginal) => {
  const original = await importOriginal<typeof import("./bot-message-group")>();
  return {
    ...original,
    BotDayLine(props: Parameters<typeof original.BotDayLine>[0]) {
      renders.push("day");
      return <original.BotDayLine {...props} />;
    },
    BotMemberRow(props: Parameters<typeof original.BotMemberRow>[0]) {
      renders.push(props.row.key);
      return <original.BotMemberRow {...props} />;
    },
    BotMessageGroup(props: Parameters<typeof original.BotMessageGroup>[0]) {
      renders.push(props.item.key);
      return <original.BotMessageGroup {...props} />;
    },
  };
});
vi.mock("./bot-card", async (importOriginal) => {
  const original = await importOriginal<typeof import("./bot-card")>();
  return {
    ...original,
    BotCardView(props: Parameters<typeof original.BotCardView>[0]) {
      renders.push(props.rowKey);
      return <original.BotCardView {...props} />;
    },
  };
});

const NOW = "2026-12-19T10:00:00.000Z";
const TURN = "7a11e000-0000-4000-8000-000000000001";
const ATTEMPT = "7a11e000-0000-4000-8000-0000000000a1";
const NOTE = "b0750000-0000-4000-8000-0000000000e1";
const PAIRS = 12;
const bot = {
  id: "bot",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
} as const;

const base = (sequence: number, turnId: string | null = null) => ({
  id: `m${sequence}`,
  sequence,
  requestId: `r${sequence}`,
  turnId,
  createdAt: "2026-12-19T09:00:00.000Z",
});
const member = (sequence: number, text = `Question ${sequence}`): BotThreadMessage => ({
  ...base(sequence, sequence > 2 * PAIRS ? TURN : null),
  view: "user",
  text,
});
const answer = (sequence: number, turnId: string | null = null): BotThreadMessage => ({
  ...base(sequence, turnId),
  view: "bot",
  html: `<p>Answer ${sequence}</p>` as Extract<BotThreadMessage, { view: "bot" }>["html"],
});
const sessionEvent: BotThreadMessage = {
  ...base(2 * PAIRS + 1),
  view: "session_event",
  event: {
    event: "review_ready",
    sentence: "Plan is ready for review",
    session: { id: NOTE, number: 1, title: "Fix login", path: "/w/acme/sessions/1" },
    stageName: "Plan",
    reason: null,
    artifactId: NOTE,
    clarificationId: null,
  },
};
const turn = (overrides: Partial<BotTurnView> = {}): BotTurnView => ({
  id: TURN,
  status: "running",
  errorCode: null,
  errorDetail: null,
  queuedAt: NOW,
  retryOfTurnId: null,
  updatedAt: NOW,
  ...overrides,
});
const delta = (offset: number, text: string): BotThreadAction => ({
  type: "reply-delta",
  delta: { turnId: TURN, attemptId: ATTEMPT, step: 0, offset, text },
});
const arrived = (messages: BotThreadMessage[], turns: BotTurnView[] = []): BotThreadAction => ({
  type: "newer-loaded",
  page: { bot: { ...bot }, messages, turns, hasOlder: false, hasMoreNewer: false },
});

const history = Array.from({ length: PAIRS }, (_, pair) => [
  member(2 * pair + 1),
  answer(2 * pair + 2),
]).flat();
const thread = (messages: BotThreadMessage[] = history, actions: BotThreadAction[] = []) =>
  actions.reduce(
    botThreadReducer,
    initialBotThreadState({ bot, messages, turns: [], hasOlder: false, hasMoreNewer: false }),
  );

/** New handlers on every render, as a parent that does not memoize them passes. */
function view(state: BotThreadState) {
  return (
    <BotChatView
      canManageWorkspace
      initialNow={NOW}
      olderStatus="idle"
      onConfirmCard={() => undefined}
      onDismissCard={() => undefined}
      onDismissPending={() => undefined}
      onForgetNote={() => undefined}
      onLoadOlder={() => undefined}
      onRetryCardRecord={() => undefined}
      onRetryTurn={() => undefined}
      onSend={() => undefined}
      onStop={() => undefined}
      state={state}
      workspaceSlug="acme"
    />
  );
}

/** The view after its clock started, with the renders so far forgotten. */
function mount(initial: BotThreadState) {
  const { container, rerender, unmount } = render(view(initial));
  act(() => vi.advanceTimersByTime(1));
  let state = initial;
  renders.length = 0;
  return {
    dispatch(action: BotThreadAction) {
      state = botThreadReducer(state, action);
      rerender(view(state));
    },
    /** The thread as shown, apart from drawings, attribute order and React's ids. */
    html() {
      const shown = container.querySelector("ol[role='log']")!.cloneNode(true) as HTMLElement;
      for (const drawing of shown.querySelectorAll("svg")) drawing.remove();
      for (const element of shown.querySelectorAll("*")) {
        const attributes = Array.from(element.attributes).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        for (const { name } of attributes) element.removeAttribute(name);
        for (const { name, value } of attributes) element.setAttribute(name, value);
      }
      return shown.innerHTML.replace(/_r_\w+_/gu, "id");
    },
    state: () => state,
    unmount,
  };
}

const composer = () => screen.getByRole("textbox", { name: "Message Wallie" });

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BotChatView row renders", () => {
  it("renders no row while the member types", () => {
    mount(thread([...history, testCardMessage(testCard("request_changes"), 2 * PAIRS + 1)]));
    for (const value of ["h", "he", "hel"]) fireEvent.change(composer(), { target: { value } });
    expect(composer()).toHaveValue("hel");
    expect(renders).toEqual([]);
  });

  it("renders only the reply being written for each piece of it", () => {
    const { dispatch } = mount(
      thread([...history], [arrived([member(2 * PAIRS + 1)], [turn()]), delta(0, "Two sessions")]),
    );
    dispatch(delta(12, " are"));
    dispatch(delta(16, " waiting."));
    expect(screen.getByText(/Two sessions are waiting\./u)).toBeInTheDocument();
    expect(new Set(renders).size).toBe(1);
    expect(renders.length).toBeLessThanOrEqual(2);
  });

  it("renders only what a new message adds or changes", () => {
    const { dispatch } = mount(thread());
    dispatch(arrived([member(2 * PAIRS + 1)], [turn()]));
    dispatch(arrived([answer(2 * PAIRS + 2, TURN)], [turn({ status: "succeeded" })]));
    expect(screen.getByText(`Answer ${2 * PAIRS + 2}`)).toBeInTheDocument();
    // The member's message, the working line, then the answer in its place.
    expect(renders.length).toBeLessThanOrEqual(4);
  });

  it("renders only the brief while the bot writes one on a session event", () => {
    const { dispatch } = mount(thread([...history, sessionEvent]));
    const brief = { briefOfMessageId: sessionEvent.id };
    dispatch(arrived([], [turn(brief)]));
    expect(screen.getByText("Writing a brief")).toBeInTheDocument();
    expect(renders).toHaveLength(1);
    dispatch(arrived([answer(2 * PAIRS + 2, TURN)], [turn({ ...brief, status: "succeeded" })]));
    expect(screen.queryByText("Writing a brief")).not.toBeInTheDocument();
    expect(screen.getByText(`Answer ${2 * PAIRS + 2}`)).toBeInTheDocument();
    expect(new Set(renders).size).toBeLessThanOrEqual(2);
    expect(renders.length).toBeLessThanOrEqual(3);
  });
});

describe("BotChatView rows that change", () => {
  const card = testCardMessage(testCard("request_changes"), 2 * PAIRS + 1);
  const saved: BotThreadMessage = {
    ...base(2 * PAIRS + 2),
    view: "memory",
    memory: { change: "saved", noteId: NOTE, note: "Prefers short answers", by: null },
  };
  const failed = turn({ status: "failed", errorCode: "bot_turn_failed", errorDetail: "It broke." });

  it("shows after each update what a freshly opened thread shows", () => {
    const live = mount(thread([...history.slice(-2), card, saved]));
    const updates: BotThreadAction[] = [
      { type: "card-local", messageId: card.id, local: { phase: "confirming" } },
      { type: "card-local", messageId: card.id, local: null },
      { type: "note-local", noteId: NOTE, local: { phase: "forgetting" } },
      {
        type: "note-forgotten",
        noteId: NOTE,
        message: {
          ...base(2 * PAIRS + 3),
          view: "memory",
          memory: {
            change: "forgotten",
            noteId: NOTE,
            note: "Prefers short answers",
            by: "member",
          },
        },
      },
      { type: "send-started", requestId: "r84", text: "Question 84" },
      { type: "send-failed", requestId: "r84", error: "network" },
      { type: "send-started", requestId: "r84", text: "Question 84" },
      { type: "send-succeeded", message: member(2 * PAIRS + 4) },
      arrived([], [turn()]),
      delta(0, "Two sessions"),
      { type: "stop-started", turnId: TURN },
      { type: "stop-failed", turnId: TURN, error: "network" },
      arrived([], [failed]),
      { type: "retry-started", turnId: TURN, requestId: "retry" },
      { type: "retry-failed", turnId: TURN, requestId: "retry", error: "network" },
      { type: "bot-updated", bot: { name: "Rex", color: "indigo" } },
      { type: "bot-updated", bot: { status: "archived" } },
    ];
    let previous = live.html();
    const unchanged: string[] = [];
    for (const update of updates) {
      live.dispatch(update);
      const html = live.html();
      const fresh = mount(live.state());
      expect(html, update.type).toBe(fresh.html());
      fresh.unmount();
      if (html === previous) unchanged.push(update.type);
      previous = html;
    }
    expect(unchanged).toEqual([]);
  });

  it("shows an edit of a card's draft, and keeps it while the thread moves on", () => {
    const { dispatch } = mount(thread([...history, card]));
    const field = () => screen.getAllByRole("textbox").find((box) => box !== composer())!;
    fireEvent.change(field(), { target: { value: "My own words" } });
    expect(field()).toHaveValue("My own words");
    dispatch(arrived([member(2 * PAIRS + 3)], [turn()]));
    fireEvent.change(composer(), { target: { value: "typing" } });
    expect(field()).toHaveValue("My own words");
  });

  it("renames today's line once the day is over, and renders nothing else for the clock", () => {
    mount(thread());
    expect(document.body).toHaveTextContent("Today");
    vi.setSystemTime(new Date("2026-12-20T10:00:00.000Z"));
    act(() => vi.advanceTimersByTime(30_000));
    expect(document.body).toHaveTextContent("Yesterday");
    expect(renders).toEqual(["day"]);
  });
});
