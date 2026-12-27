// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  TEST_ANSWER,
  TEST_FEEDBACK,
  TEST_PROMPT,
  TEST_QUESTION,
  testCard,
  testCardMessage,
  testNewSessionCard,
  testResolution,
} from "./bot-card.fixtures";
import { BotChatView, BOT_STARTER_PROMPTS } from "./bot-chat-view";
import type { BotThreadMessage, BotThreadPage, BotTurnView } from "./bot-thread-contracts";
import {
  botThreadReducer,
  initialBotThreadState,
  type BotCardLocalState,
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
const user: BotThreadMessage = {
  id: "m1",
  sequence: 1,
  requestId: "r1",
  turnId: "t1",
  createdAt: "2026-12-19T10:00:00.000Z",
  view: "user",
  text: "<b>hello</b>",
};
const page = (messages: BotThreadMessage[], extra: Partial<BotThreadPage> = {}): BotThreadPage => ({
  bot,
  messages,
  turns: [],
  hasOlder: false,
  hasMoreNewer: false,
  ...extra,
});

function renderView(
  state: BotThreadState,
  props: {
    canManageWorkspace?: boolean;
    detailsOpen?: boolean;
    onToggleDetails?: () => void;
    onRetryTurn?: (turnId: string) => void;
    onStop?: () => void;
    onUnarchive?: () => Promise<string | null>;
    takeComposerFocus?: () => boolean;
  } = {},
) {
  const onSend = vi.fn();
  render(
    <BotChatView
      canManageWorkspace={props.canManageWorkspace ?? true}
      detailsOpen={props.detailsOpen}
      initialNow="2026-12-19T10:00:00.000Z"
      olderStatus="idle"
      onDismissPending={vi.fn()}
      onConfirmCard={vi.fn()}
      onDismissCard={vi.fn()}
      onRetryCardRecord={vi.fn()}
      onLoadOlder={vi.fn()}
      onRetryTurn={props.onRetryTurn}
      onSend={onSend}
      onStop={props.onStop}
      onToggleDetails={props.onToggleDetails}
      onUnarchive={props.onUnarchive}
      state={state}
      takeComposerFocus={props.takeComposerFocus}
      workspaceSlug="acme"
    />,
  );
  return {
    onSend,
    get composer() {
      return screen.getByRole("textbox", { name: "Message Wallie" });
    },
  };
}

describe("BotChatView", () => {
  it("sends a starter prompt from a new thread's hello", () => {
    const { onSend } = renderView(initialBotThreadState(page([])));
    expect(screen.getByRole("heading", { level: 2, name: "Wallie" })).toBeInTheDocument();
    expect(document.querySelector("[data-wallie-mood='hello']")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: BOT_STARTER_PROMPTS[0] }));
    expect(onSend).toHaveBeenCalledWith(BOT_STARTER_PROMPTS[0]);
  });

  it("sends on Enter, keeps Shift+Enter for a new line, and clears the draft", () => {
    const { composer, onSend } = renderView(initialBotThreadState(page([user])));
    fireEvent.change(composer, { target: { value: "  hi there \n" } });
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("hi there");
    expect(composer).toHaveValue("");
  });

  it("refuses an over-long draft before submitting and says by how much", () => {
    const { composer, onSend } = renderView(initialBotThreadState(page([])));
    fireEvent.change(composer, { target: { value: "a".repeat(16_005) } });
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.getByText("16,005 / 16,000")).toBeInTheDocument();
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText(/Shorten your message by 5 characters/u)).toBeInTheDocument();
  });

  it("renders user text as text, inside a labelled log", () => {
    renderView(initialBotThreadState(page([user])));
    const log = screen.getByRole("log", { name: "Conversation with Wallie" });
    expect(within(log).getByText("<b>hello</b>")).toBeInTheDocument();
    expect(log.querySelector("b")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Wallie: Thinking it through");
  });

  it("shows a failed turn's detail as plain text", () => {
    renderView(
      initialBotThreadState(
        page([user], {
          turns: [
            {
              id: "t1",
              status: "failed",
              errorCode: "message_conflict",
              errorDetail: "<img src=x onerror=alert(1)>",
              queuedAt: "2026-12-19T09:59:00.000Z",
              retryOfTurnId: null,
              updatedAt: "2026-12-19T10:00:00.000Z",
            },
          ],
        }),
      ),
    );
    expect(screen.getByText("Wallie couldn’t finish this reply.")).toBeInTheDocument();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("button", { name: /try again/iu })).toBeNull();
  });

  const failedTurn = (errorCode: string, errorDetail: string | null = null) => ({
    id: "t1",
    status: "failed" as const,
    errorCode,
    errorDetail,
    queuedAt: "2026-12-19T09:59:00.000Z",
    retryOfTurnId: null,
    updatedAt: "2026-12-19T10:00:00.000Z",
  });
  const notice = (
    kind: "openrouter_key_required" | "openrouter_payment_required" | "bot_turn_failed",
    errorCode: string,
    text: string,
  ): BotThreadMessage => ({
    id: "m2",
    sequence: 2,
    requestId: "r2",
    turnId: "t1",
    createdAt: "2026-12-19T10:00:05.000Z",
    view: "notice",
    notice: {
      kind,
      errorCode,
      secretName: kind === "openrouter_key_required" ? "OPENROUTER_API_KEY" : null,
    },
    text,
  });

  it.each([
    [true, "link"],
    [false, "text"],
  ])("tells a viewer who can manage the workspace (%s) how to add the key", (canManage, kind) => {
    renderView(
      initialBotThreadState(page([user], { turns: [failedTurn("openrouter_key_missing")] })),
      {
        canManageWorkspace: canManage,
      },
    );
    expect(screen.getByText("Wallie needs an OpenRouter API key to reply.")).toBeInTheDocument();
    expect(screen.getByText("OPENROUTER_API_KEY")).toBeInTheDocument();
    const link = screen.queryByRole("link", {
      name: "Workspace → Integrations → Workspace secrets",
    });
    if (kind === "link") {
      expect(link).toHaveAttribute("href", "/w/acme/workspace/integrations#workspace-secrets");
    } else {
      expect(link).toBeNull();
      expect(screen.getByText(/Ask a workspace owner or admin/u)).toBeInTheDocument();
    }
  });

  it("reports a failed turn once when the runner already posted its notice", () => {
    renderView(
      initialBotThreadState(
        page(
          [
            user,
            notice(
              "openrouter_key_required",
              "openrouter_key_rejected",
              "OpenRouter rejected this workspace's API key.",
            ),
          ],
          { turns: [failedTurn("openrouter_key_rejected", "OpenRouter rejected the key.")] },
        ),
      ),
    );
    expect(screen.getAllByText("OpenRouter rejected this workspace’s API key.")).toHaveLength(1);
    expect(document.querySelectorAll("[data-bot-notice]")).toHaveLength(1);
    expect(document.querySelector("[data-bot-turn-outcome]")).toBeNull();
    expect(screen.getByText(/Save a workspace secret named/u)).toBeInTheDocument();
  });

  it.each([
    [true, /Add credit to the OpenRouter account/u],
    [false, /Ask a workspace owner or admin to add credit/u],
  ])("gives a payment-required notice its own copy (manager: %s)", (canManage, copy) => {
    renderView(
      initialBotThreadState(
        page(
          [
            user,
            notice(
              "openrouter_payment_required",
              "openrouter_payment_required",
              "OpenRouter declined the request for lack of credits on this workspace's key.",
            ),
          ],
          { turns: [failedTurn("openrouter_payment_required")] },
        ),
      ),
      { canManageWorkspace: canManage },
    );
    expect(
      screen.getByText("Wallie can’t reply until this workspace’s OpenRouter account has credit."),
    ).toBeInTheDocument();
    expect(screen.getByText(copy)).toBeInTheDocument();
    expect(screen.queryByText("Wallie couldn’t finish this reply.")).toBeNull();
    expect(document.querySelectorAll("[data-bot-notice]")).toHaveLength(1);
  });

  it.each([
    [true, "bot_spend_limit_reached", /daily spending limit/u],
    [false, "bot_spend_limit_reached", /daily spending limit/u],
    [true, "bot_call_limit_reached", /daily limit on model calls/u],
    [false, "bot_call_limit_reached", /daily limit on model calls/u],
  ] as const)(
    "says when a spend limit lifts and who can change it (manager: %s, %s)",
    (canManage, errorCode, title) => {
      const onRetryTurn = vi.fn();
      renderView(
        initialBotThreadState(
          page(
            [
              user,
              {
                id: "m2",
                sequence: 2,
                requestId: "r2",
                turnId: "t1",
                createdAt: "2026-12-19T10:00:05.000Z",
                view: "notice",
                notice: {
                  kind: "bot_spend_limit",
                  errorCode,
                  secretName: null,
                  retryAt: "2026-12-20T09:30:00.000Z",
                },
                text: "Your bots reached a limit.",
              },
            ],
            { turns: [failedTurn(errorCode)] },
          ),
        ),
        { canManageWorkspace: canManage, onRetryTurn },
      );
      const shown = document.querySelector('[data-bot-notice="bot_spend_limit"]') as HTMLElement;
      expect(document.querySelectorAll("[data-bot-notice]")).toHaveLength(1);
      expect(within(shown).getByText(title)).toBeInTheDocument();
      expect(within(shown).getByText(/You can send your message again after/u)).toBeInTheDocument();
      expect(shown.querySelector('time[datetime="2026-12-20T09:30:00.000Z"]')).not.toBeNull();
      const link = within(shown).queryByRole("link", {
        name: "Workspace → Usage & retention → Bot spending",
      });
      if (canManage) {
        expect(link).toHaveAttribute("href", "/w/acme/workspace/usage#bot-spending");
      } else {
        expect(link).toBeNull();
        expect(
          within(shown).getByText(/A workspace owner or admin can change the limit/u),
        ).toBeInTheDocument();
      }
      // Not retryable: trying again would meet the same limit.
      expect(screen.queryByRole("button", { name: /try again/iu })).toBeNull();
    },
  );

  it("reads a spend limit failure from the turn alone, without a time it was not given", () => {
    renderView(
      initialBotThreadState(page([user], { turns: [failedTurn("bot_call_limit_reached")] })),
    );
    const shown = document.querySelector('[data-bot-notice="bot_spend_limit"]') as HTMLElement;
    expect(within(shown).getByText(/daily limit on model calls/u)).toBeInTheDocument();
    expect(within(shown).getByText(/once your oldest use ages out/u)).toBeInTheDocument();
  });

  it("shows other runner failures with their fixed detail and code", () => {
    renderView(
      initialBotThreadState(
        page(
          [
            user,
            notice("bot_turn_failed", "turn_timeout", "The reply took too long and was stopped."),
          ],
          {
            turns: [failedTurn("turn_timeout", "The reply took too long and was stopped.")],
          },
        ),
      ),
    );
    expect(screen.getByText("Wallie couldn’t finish this reply.")).toBeInTheDocument();
    expect(screen.getAllByText("The reply took too long and was stopped.")).toHaveLength(1);
    expect(screen.getByText("turn_timeout")).toBeInTheDocument();
  });

  it("offers Retry only for a send that can be retried with the same request", () => {
    const onSend = vi.fn();
    const state = {
      ...initialBotThreadState(page([user])),
      pending: [
        { requestId: "req", text: "again", status: "failed" as const, error: "network" as const },
      ],
    };
    render(
      <BotChatView
        canManageWorkspace
        initialNow="2026-12-19T10:00:00.000Z"
        olderStatus="idle"
        onDismissPending={vi.fn()}
        onConfirmCard={vi.fn()}
        onDismissCard={vi.fn()}
        onRetryCardRecord={vi.fn()}
        onLoadOlder={vi.fn()}
        onSend={onSend}
        state={state}
        workspaceSlug="acme"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onSend).toHaveBeenCalledWith("again", "req");
  });

  it("keeps a failed message's text when Edit is used while another draft is being written", () => {
    const onDismissPending = vi.fn();
    const state = {
      ...initialBotThreadState(page([user])),
      pending: [
        { requestId: "req", text: "first", status: "failed" as const, error: "network" as const },
      ],
    };
    render(
      <BotChatView
        canManageWorkspace
        initialNow="2026-12-19T10:00:00.000Z"
        olderStatus="idle"
        onDismissPending={onDismissPending}
        onConfirmCard={vi.fn()}
        onDismissCard={vi.fn()}
        onRetryCardRecord={vi.fn()}
        onLoadOlder={vi.fn()}
        onSend={vi.fn()}
        state={state}
        workspaceSlug="acme"
      />,
    );
    const composer = screen.getByRole("textbox", { name: "Message Wallie" });
    fireEvent.change(composer, { target: { value: "second \n" } });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(composer).toHaveValue("second\n\nfirst");
    expect(onDismissPending).toHaveBeenCalledWith("req");
  });

  it("replaces the composer with the archived note for an archived bot", () => {
    renderView(initialBotThreadState({ ...page([user]), bot: { ...bot, status: "archived" } }));
    expect(screen.queryByRole("textbox", { name: "Message Wallie" })).toBeNull();
    expect(screen.getByText(/Wallie is archived/u)).toHaveTextContent(
      "Unarchive it from Details or from Archived bots in Settings to talk again.",
    );
  });
});

describe("BotChatView briefs", () => {
  const session = { id: "s7", number: 7, title: "Ship the importer", path: "/w/acme/sessions/7" };
  const brief: BotThreadMessage = {
    id: "m2",
    sequence: 2,
    requestId: "r2",
    turnId: "b1",
    createdAt: "2026-12-19T10:00:00.000Z",
    view: "bot",
    html: "<p>Ready for review.</p>" as Extract<BotThreadMessage, { view: "bot" }>["html"],
    brief: { event: "review_ready", session },
  };
  const briefTurn = (status: BotTurnView["status"], errorCode: string | null = null) => ({
    id: "b1",
    status,
    errorCode,
    errorDetail: errorCode ? "The model provider did not answer." : null,
    queuedAt: "2026-12-19T10:00:00.000Z",
    retryOfTurnId: null,
    briefOfMessageId: "m1",
    updatedAt: "2026-12-19T10:00:00.000Z",
  });

  it("labels a brief and links the session it is about", () => {
    renderView(initialBotThreadState(page([brief], { turns: [briefTurn("succeeded")] })));
    const row = document.querySelector("[data-bot-brief='review_ready']") as HTMLElement;
    expect(within(row).getByText("Brief")).toBeInTheDocument();
    expect(
      within(row).getByRole("link", { name: "Brief about session #7: Ship the importer" }),
    ).toHaveAttribute("href", "/w/acme/sessions/7");
    expect(within(row).getByText("Ready for review.")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says a brief is being written, and shows no failure or Try again when one fails", () => {
    renderView(initialBotThreadState(page([], { turns: [briefTurn("running")] })));
    expect(screen.getByRole("status")).toHaveTextContent("Wallie: Writing a brief");
    cleanup();
    renderView(
      initialBotThreadState(page([], { turns: [briefTurn("failed", "provider_unavailable")] })),
      { onRetryTurn: vi.fn() },
    );
    expect(screen.queryByText(/did not answer/u)).toBeNull();
    expect(screen.queryByRole("button", { name: /Try again/u })).toBeNull();
  });
});

describe("BotChatView action cards", () => {
  const approve = testCardMessage(testCard("approve"), 2);
  const archive = testCardMessage(
    testCard("archive", { session: { ...testCard("archive").session, number: 31 } }),
    3,
  );

  function renderCards(
    messages: BotThreadMessage[],
    {
      cards = {},
      archived = false,
      createdSessions = {},
    }: {
      cards?: Record<string, BotCardLocalState>;
      archived?: boolean;
      createdSessions?: Record<string, string>;
    } = {},
  ) {
    const handlers = {
      onConfirmCard: vi.fn(),
      onDismissCard: vi.fn(),
      onRetryCardRecord: vi.fn(),
    };
    const base = initialBotThreadState(
      page([user, ...messages], archived ? { bot: { ...bot, status: "archived" } } : {}),
    );
    const view = render(
      <BotChatView
        canManageWorkspace
        initialNow="2026-12-19T10:00:00.000Z"
        olderStatus="idle"
        onDismissPending={vi.fn()}
        onLoadOlder={vi.fn()}
        onSend={vi.fn()}
        state={{ ...base, cards, createdSessions }}
        workspaceSlug="acme"
        {...handlers}
      />,
    );
    return { ...handlers, view };
  }

  it("names each button after its action and target, and confirms through the handler", () => {
    const { onConfirmCard, onDismissCard } = renderCards([approve, archive]);
    const confirm = screen.getByRole("button", { name: "Approve Plan v2 of #12" });
    expect(confirm).toHaveTextContent("Approve");
    expect(screen.getByRole("link", { name: "#12 Fix the flaky test" })).toHaveAttribute(
      "href",
      "/w/acme/sessions/12",
    );
    expect(screen.getAllByText(/Nothing changes until you confirm\./u)).toHaveLength(2);
    fireEvent.click(confirm);
    expect(onConfirmCard).toHaveBeenCalledWith(approve, approve.card);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss “Archive #31”" }));
    expect(onDismissCard).toHaveBeenCalledWith(archive, archive.card);
  });

  it("disables both buttons while confirming", () => {
    renderCards([approve], { cards: { [approve.id]: { phase: "confirming" } } });
    const confirm = screen.getByRole("button", { name: "Approve Plan v2 of #12" });
    expect(confirm).toBeDisabled();
    // The pending state is on the button itself.
    expect(confirm).toHaveTextContent("Approving…");
    expect(screen.getByRole("button", { name: "Dismiss “Approve Plan v2 of #12”" })).toBeDisabled();
  });

  it.each([
    ["confirmed", null, /Approved Plan v2 of #12\./u],
    ["dismissed", null, /Dismissed: Approve Plan v2 for #12\. Nothing was changed\./u],
    ["failed", "stale_version", /The session changed since this was proposed/u],
    ["failed", "unconfirmed", /couldn’t confirm whether it went through/u],
  ] as const)("collapses a %s card to one line without buttons", (outcome, code, text) => {
    renderCards([approve, testResolution(approve.id, outcome, 4, code)]);
    expect(screen.queryByRole("button", { name: /Approve Plan/u })).not.toBeInTheDocument();
    expect(screen.queryByText("Needs your OK")).not.toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText("Confirmed.")).not.toBeInTheDocument();
    if (outcome === "failed") {
      expect(screen.getByRole("link", { name: "Open #12" })).toHaveAttribute(
        "href",
        "/w/acme/sessions/12",
      );
    }
  });

  it("shows an expired card without buttons", () => {
    renderCards([testCardMessage(testCard("approve", { expiresAt: "2026-12-19T09:00:00.000Z" }))]);
    expect(screen.queryByRole("button", { name: /Approve Plan/u })).not.toBeInTheDocument();
    expect(screen.getByText(/this request expired\. Nothing was changed\./u)).toBeInTheDocument();
  });

  it("closes cards on an archived bot", () => {
    renderCards([approve], { archived: true });
    expect(screen.queryByRole("button", { name: /Approve Plan/u })).not.toBeInTheDocument();
    expect(screen.getByText(/can’t be confirmed here/u)).toBeInTheDocument();
  });

  it("offers to save a result again without repeating the action", () => {
    const { onRetryCardRecord, onConfirmCard } = renderCards([approve], {
      cards: { [approve.id]: { phase: "record_failed", outcome: "confirmed", resultCode: null } },
    });
    expect(
      screen.queryByRole("button", { name: "Approve Plan v2 of #12" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Save the result of “Approve Plan v2 of #12”" }),
    );
    expect(onRetryCardRecord).toHaveBeenCalledWith(approve);
    expect(onConfirmCard).not.toHaveBeenCalled();
  });

  it("keeps focus on the card when it settles", () => {
    const { view } = renderCards([approve], { cards: { [approve.id]: { phase: "confirming" } } });
    screen.getByRole("button", { name: "Approve Plan v2 of #12" }).focus();
    const base = initialBotThreadState(
      page([user, approve, testResolution(approve.id, "confirmed", 4)]),
    );
    view.rerender(
      <BotChatView
        canManageWorkspace
        initialNow="2026-12-19T10:00:00.000Z"
        olderStatus="idle"
        onConfirmCard={vi.fn()}
        onDismissCard={vi.fn()}
        onDismissPending={vi.fn()}
        onLoadOlder={vi.fn()}
        onRetryCardRecord={vi.fn()}
        onSend={vi.fn()}
        state={base}
        workspaceSlug="acme"
      />,
    );
    expect(document.activeElement).toHaveTextContent(/Approved Plan v2 of #12\./u);
  });

  it("shows a card it cannot act on as text", () => {
    renderCards([
      { ...approve, card: { kind: "unknown", sentence: "Answer the clarification on #12." } },
    ]);
    expect(screen.getByText("Answer the clarification on #12.")).toBeInTheDocument();
    expect(screen.getByText(/can’t act on this request/u)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Dismiss/u })).not.toBeInTheDocument();
  });

  describe("text cards", () => {
    const requestChanges = testCardMessage(testCard("request_changes"), 5);
    const answer = testCardMessage(testCard("answer_clarification"), 6);
    const newSession = testCardMessage(testNewSessionCard(), 7);
    const region = (name: string) => screen.getByRole("region", { name });

    const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLTextAreaElement;

    it("shows the drafted feedback in full, as plain text in an editable box", () => {
      const { onConfirmCard } = renderCards([requestChanges]);
      const text = field("Feedback Wallie drafted");
      // Exactly the stored text: whitespace kept, nothing rendered as Markdown or HTML.
      expect(text.value).toBe(TEST_FEEDBACK);
      expect(text.tagName).toBe("TEXTAREA");
      expect(text).toBeEnabled();
      expect(text).not.toHaveAttribute("aria-invalid");
      expect(text.className).toMatch(/overflow-y-auto/u);
      expect(text.className).toMatch(/max-h-64/u);
      expect(
        screen.getByText(`${Array.from(TEST_FEEDBACK).length} of 4,000 characters`),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reset to the draft" })).toBeNull();
      expect(screen.getByText(/Nothing is sent until you confirm\./u)).toBeInTheDocument();
      const confirm = screen.getByRole("button", { name: "Request changes to Plan v2 of #12" });
      expect(confirm).toHaveTextContent("Request changes");
      fireEvent.click(confirm);
      expect(onConfirmCard).toHaveBeenCalledWith(requestChanges, requestChanges.card);
    });

    it("shows the question and the drafted answer", () => {
      renderCards([answer]);
      expect(region("Question").textContent).toBe(TEST_QUESTION);
      expect(field("Answer Wallie drafted").value).toBe(TEST_ANSWER);
      expect(
        screen.getByText(`${Array.from(TEST_ANSWER).length} of 2,000 characters`),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Send the answer to the question on #12" }),
      ).toHaveTextContent("Send answer");
    });

    it("shows a new session's factory, title and prompt, and confirms it", () => {
      const { onConfirmCard, onDismissCard } = renderCards([newSession]);
      expect(screen.getByText("Platform")).toBeInTheDocument();
      expect(screen.getByText("CSV export")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Start a session in Platform" })).toBeVisible();
      expect(field("Prompt Wallie drafted").value).toBe(TEST_PROMPT);
      fireEvent.click(screen.getByRole("button", { name: "Start a session in Platform" }));
      expect(onConfirmCard).toHaveBeenCalledWith(newSession, newSession.card);
      fireEvent.click(
        screen.getByRole("button", { name: "Dismiss “Start a session in Platform”" }),
      );
      expect(onDismissCard).toHaveBeenCalledWith(newSession, newSession.card);
    });

    it("says when a new session has no drafted title", () => {
      renderCards([
        testCardMessage(testNewSessionCard({ input: { title: null, prompt: "Fix it." } }), 7),
      ]);
      expect(
        screen.getByText(/No title: Wallie names the session from the prompt\./u),
      ).toBeInTheDocument();
    });

    it("links the session this tab started, and the stored path after a reload", () => {
      renderCards([newSession, testResolution(newSession.id, "confirmed", 8)], {
        createdSessions: { [newSession.id]: "/w/acme/sessions/41" },
      });
      expect(screen.getByRole("link", { name: "Open the new session" })).toHaveAttribute(
        "href",
        "/w/acme/sessions/41",
      );
      cleanup();
      const started = testResolution(newSession.id, "confirmed", 8);
      started.resolution.sessionPath = "/w/acme/sessions/41";
      started.resolution.sessionNumber = 41;
      renderCards([newSession, started]);
      expect(screen.getByRole("link", { name: "Open the new session" })).toHaveAttribute(
        "href",
        "/w/acme/sessions/41",
      );
      cleanup();
      renderCards([newSession, testResolution(newSession.id, "confirmed", 8)]);
      expect(screen.queryByRole("link", { name: "Open the new session" })).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
        "href",
        "/w/acme/sessions",
      );
    });

    it.each([
      [
        "dismissed",
        null,
        /Dismissed: Start a session in Platform\. Nothing was sent or changed\./u,
      ],
      ["failed", "session_options_changed", /definition changed since this was proposed/u],
      ["failed", "unconfirmed", /couldn’t confirm whether the session was started/u],
    ] as const)(
      "shows a %s new-session card without buttons, the draft one press away",
      (outcome, code, copy) => {
        renderCards([newSession, testResolution(newSession.id, outcome, 8, code)]);
        expect(screen.queryByRole("button", { name: /Start a session/u })).not.toBeInTheDocument();
        expect(screen.getByText(copy)).toBeInTheDocument();
        expect(screen.queryByRole("region", { name: "Prompt Wallie drafted" })).toBeNull();
        const show = screen.getByRole("button", { name: "Show the draft" });
        expect(show).toHaveAttribute("aria-expanded", "false");
        fireEvent.click(show);
        expect(screen.getByRole("button", { name: "Hide" })).toHaveAttribute(
          "aria-expanded",
          "true",
        );
        expect(region("Prompt Wallie drafted").textContent).toBe(TEST_PROMPT);
      },
    );

    it("keeps the text visible while confirming, and one press away once sent", () => {
      renderCards([requestChanges], { cards: { [requestChanges.id]: { phase: "confirming" } } });
      expect(
        screen.getByRole("button", { name: "Request changes to Plan v2 of #12" }),
      ).toHaveTextContent("Sending feedback…");
      expect(field("Feedback Wallie drafted").value).toBe(TEST_FEEDBACK);
      expect(field("Feedback Wallie drafted")).toBeDisabled();
      cleanup();
      renderCards([requestChanges, testResolution(requestChanges.id, "confirmed", 8)]);
      expect(
        screen.getByText(/Sent feedback on Plan v2 of #12\. The stage runs again\./u),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "What was sent" }));
      expect(region("Feedback Wallie drafted").textContent).toBe(TEST_FEEDBACK);
      expect(screen.queryByText("Edited from Wallie’s draft")).toBeNull();
    });

    describe("editing the draft", () => {
      const confirmButton = () =>
        screen.getByRole("button", { name: "Request changes to Plan v2 of #12" });
      const type = (value: string) =>
        fireEvent.change(field("Feedback Wallie drafted"), { target: { value } });

      it("confirms untouched text without an edit", () => {
        const { onConfirmCard } = renderCards([requestChanges]);
        fireEvent.click(confirmButton());
        expect(onConfirmCard).toHaveBeenCalledTimes(1);
        expect(onConfirmCard.mock.calls[0]).toEqual([requestChanges, requestChanges.card]);
      });

      it("confirms an edit as the normalized text, and counts what is typed", () => {
        const { onConfirmCard } = renderCards([requestChanges]);
        type("  Keep the old handler.\n\nAdd a retry test.\n ");
        expect(screen.getByText("40 of 4,000 characters")).toBeInTheDocument();
        fireEvent.click(confirmButton());
        expect(onConfirmCard).toHaveBeenCalledWith(
          requestChanges,
          requestChanges.card,
          "Keep the old handler.\n\nAdd a retry test.",
        );
      });

      it("treats an edit equal to the draft once normalized as untouched", () => {
        const { onConfirmCard } = renderCards([requestChanges]);
        type(`\n${TEST_FEEDBACK}  \n`);
        // The box differs from the draft, so Reset is offered…
        expect(screen.getByRole("button", { name: "Reset to the draft" })).toBeInTheDocument();
        fireEvent.click(confirmButton());
        // …but what would be sent is the draft itself.
        expect(onConfirmCard.mock.calls[0]).toEqual([requestChanges, requestChanges.card]);
      });

      it.each([
        ["", "The feedback is empty. Write one, or reset to the draft."],
        ["   \n\t ", "The feedback is empty. Write one, or reset to the draft."],
        ["x".repeat(4_001), "Shorten the feedback by 1 character."],
        ["x".repeat(4_010), "Shorten the feedback by 10 characters."],
        ["Keep\u0007it", "Remove the hidden control characters"],
        ["Keep\u200bit", "Remove the invisible formatting characters"],
      ])("refuses an edit it can't send: %j", (value, copy) => {
        const { onConfirmCard } = renderCards([requestChanges]);
        type(value);
        const text = field("Feedback Wallie drafted");
        expect(text).toHaveAttribute("aria-invalid", "true");
        const problem = document.querySelector("[data-bot-card-problem]") as HTMLElement;
        expect(problem.textContent).toContain(copy);
        expect(text.getAttribute("aria-describedby")?.split(" ")).toContain(problem.id);
        expect(confirmButton()).toBeDisabled();
        fireEvent.click(confirmButton());
        fireEvent.keyDown(text, { key: "Enter", metaKey: true });
        expect(onConfirmCard).not.toHaveBeenCalled();
        // Fixing it clears the problem.
        type("Better feedback.");
        expect(text).not.toHaveAttribute("aria-invalid");
        expect(document.querySelector("[data-bot-card-problem]")).toBeNull();
        expect(confirmButton()).toBeEnabled();
      });

      it("resets to the bot's draft", () => {
        renderCards([requestChanges]);
        type("Something else.");
        fireEvent.click(screen.getByRole("button", { name: "Reset to the draft" }));
        expect(field("Feedback Wallie drafted").value).toBe(TEST_FEEDBACK);
        expect(document.activeElement).toBe(field("Feedback Wallie drafted"));
        expect(screen.queryByRole("button", { name: "Reset to the draft" })).toBeNull();
      });

      it("keeps the edit when the thread updates", () => {
        const { view, ...handlers } = renderCards([requestChanges]);
        type("My own feedback.");
        const later: BotThreadMessage = {
          id: "m9",
          sequence: 9,
          requestId: "r9",
          turnId: "t9",
          createdAt: "2026-12-19T10:06:00.000Z",
          view: "user",
          text: "And another thing",
        };
        view.rerender(
          <BotChatView
            canManageWorkspace
            initialNow="2026-12-19T10:00:00.000Z"
            olderStatus="idle"
            onDismissPending={vi.fn()}
            onLoadOlder={vi.fn()}
            onSend={vi.fn()}
            // A fresh state object with the same card and a newer message, as a merge makes.
            state={initialBotThreadState(page([user, { ...requestChanges }, later]))}
            workspaceSlug="acme"
            {...handlers}
          />,
        );
        expect(screen.getByText("And another thing")).toBeInTheDocument();
        expect(field("Feedback Wallie drafted").value).toBe("My own feedback.");
        fireEvent.click(confirmButton());
        expect(handlers.onConfirmCard).toHaveBeenCalledWith(
          requestChanges,
          requestChanges.card,
          "My own feedback.",
        );
      });

      it("confirms with Cmd or Ctrl+Enter, and Enter alone adds a line", () => {
        const { onConfirmCard } = renderCards([requestChanges]);
        const text = field("Feedback Wallie drafted");
        expect(fireEvent.keyDown(text, { key: "Enter" })).toBe(true);
        expect(fireEvent.keyDown(text, { key: "Enter", shiftKey: true })).toBe(true);
        expect(onConfirmCard).not.toHaveBeenCalled();
        type("Edited.");
        expect(fireEvent.keyDown(text, { key: "Enter", metaKey: true })).toBe(false);
        expect(onConfirmCard).toHaveBeenLastCalledWith(
          requestChanges,
          requestChanges.card,
          "Edited.",
        );
        fireEvent.keyDown(text, { key: "Enter", ctrlKey: true });
        expect(onConfirmCard).toHaveBeenCalledTimes(2);
      });

      it("comes before the buttons in tab order", () => {
        renderCards([requestChanges]);
        const text = field("Feedback Wallie drafted");
        expect(
          text.compareDocumentPosition(confirmButton()) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(text).not.toHaveAttribute("tabindex");
      });

      it("shows the edited text that was sent, marked as edited", () => {
        renderCards([
          requestChanges,
          testResolution(requestChanges.id, "confirmed", 8, null, "What I really sent."),
        ]);
        expect(screen.queryByRole("textbox", { name: "Feedback Wallie drafted" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "What was sent" }));
        expect(region("Your feedback").textContent).toBe("What I really sent.");
        expect(screen.getByText("Edited from Wallie’s draft")).toBeInTheDocument();
      });

      it("shows the edited text while the outcome is being saved", () => {
        renderCards([requestChanges], {
          cards: {
            [requestChanges.id]: {
              phase: "record_failed",
              outcome: "confirmed",
              resultCode: null,
              sentText: "Sent, not saved yet.",
            },
          },
        });
        fireEvent.click(screen.getByRole("button", { name: "What was sent" }));
        expect(region("Your feedback").textContent).toBe("Sent, not saved yet.");
        expect(screen.getByText("Edited from Wallie’s draft")).toBeInTheDocument();
      });
    });

    it("shows an expired or closed text card without buttons", () => {
      renderCards([
        testCardMessage(testNewSessionCard({ expiresAt: "2026-12-19T09:00:00.000Z" }), 7),
      ]);
      expect(
        screen.getByText(/this request expired\. Nothing was sent or changed\./u),
      ).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open Sessions" })).toHaveAttribute(
        "href",
        "/w/acme/sessions",
      );
      cleanup();
      renderCards([answer], { archived: true });
      expect(screen.queryByRole("button", { name: /Send the answer/u })).not.toBeInTheDocument();
      expect(screen.getByText(/can’t be confirmed here/u)).toBeInTheDocument();
    });
  });

  describe("session events", () => {
    const event = (
      sequence: number,
      kind: "review_ready" | "clarification_asked" | "run_failed" | "session_done",
      sentence: string,
      reason: "run_error" | "budget_exhausted" | null = null,
    ): BotThreadMessage => ({
      id: `e${sequence}`,
      sequence,
      requestId: `er${sequence}`,
      turnId: null,
      createdAt: "2026-12-19T10:05:00.000Z",
      view: "session_event",
      event: {
        event: kind,
        sentence,
        session: {
          id: "b0750000-0000-4000-8000-000000000001",
          number: 142,
          title: "Fix flaky checkout test",
          path: "/w/acme/sessions/142",
        },
        stageName: "Plan",
        reason,
        artifactId: null,
        clarificationId: null,
      },
    });

    it("shows each notice as one line with its session, and no questions once answered", () => {
      renderView(
        initialBotThreadState(
          page([
            user,
            event(2, "review_ready", "The Plan stage (version 2) of #142 is ready for review."),
            event(3, "clarification_asked", "#142 has a question waiting for an answer."),
            event(
              4,
              "run_failed",
              "#142 stopped: its execution budget is exhausted.",
              "budget_exhausted",
            ),
            event(5, "session_done", "#142 was approved at its last stage and is done."),
          ]),
        ),
      );
      const log = screen.getByRole("log", { name: "Conversation with Wallie" });
      expect(within(log).getByText("Ready for review")).toBeInTheDocument();
      expect(within(log).getByText("Question waiting")).toBeInTheDocument();
      expect(within(log).getByText("Budget exhausted")).toBeInTheDocument();
      expect(within(log).getByText("Done")).toBeInTheDocument();
      const review = log.querySelector("[data-bot-session-event='review_ready']") as HTMLElement;
      expect(review).toHaveTextContent(/^Ready for reviewPlan of #142 Fix flaky checkout test/u);
      const links = within(log).getAllByRole("link");
      expect(links.map((link) => link.getAttribute("href"))).toEqual(
        Array(4).fill("/w/acme/sessions/142"),
      );
      expect(links.map((link) => link.textContent)).toEqual(Array(4).fill("#142"));
      expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
        "Review #142: Fix flaky checkout test",
        "Answer #142: Fix flaky checkout test",
        "Open #142: Fix flaky checkout test",
        "Open #142: Fix flaky checkout test",
      ]);
      // Each later event about #142 answers the one before it, and Done asks nothing.
      expect(within(log).queryByRole("button")).not.toBeInTheDocument();
      expect(log.querySelectorAll("[data-bot-event-waiting]")).toHaveLength(0);
      expect(document.querySelector("[data-bot-waiting-tray]")).toBeNull();
    });

    it("offers the questions for a waiting event and sends the one pressed", () => {
      const other = (
        sequence: number,
        number: number,
        kind: "run_failed" | "clarification_asked",
        reason: "run_error" | "budget_exhausted" | null = null,
      ) => {
        const base = event(sequence, kind, `#${number} changed.`, reason);
        if (base.view !== "session_event") throw new Error("not an event");
        return {
          ...base,
          event: {
            ...base.event,
            session: {
              ...base.event.session,
              id: `b0750000-0000-4000-8000-${String(number).padStart(12, "0")}`,
              number,
              path: `/w/acme/sessions/${number}`,
            },
            stageName: kind === "run_failed" ? "Build" : null,
          },
        };
      };
      const { onSend } = renderView(
        initialBotThreadState(
          page([
            user,
            event(2, "review_ready", "The Plan stage (version 2) of #142 is ready for review."),
            other(3, 131, "run_failed", "run_error"),
            other(4, 128, "run_failed", "budget_exhausted"),
            other(5, 139, "clarification_asked"),
          ]),
        ),
      );
      const log = screen.getByRole("log", { name: "Conversation with Wallie" });
      expect(
        within(log)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual([
        "Brief me",
        "Draft feedback",
        "Approve",
        "Why?",
        "Retry",
        "Why?",
        "Draft an answer",
      ]);
      expect(log.querySelector("[data-bot-session-event='run_failed']")).toHaveTextContent(
        /Build run of #131/u,
      );
      fireEvent.click(
        within(log).getByRole("button", { name: "Ask Wallie: Draft feedback for #142" }),
      );
      expect(onSend).toHaveBeenCalledWith("Draft feedback for #142");
      // Approving only asks the bot, which proposes a card the member confirms.
      fireEvent.click(within(log).getByRole("button", { name: "Ask Wallie: Approve #142" }));
      expect(onSend).toHaveBeenLastCalledWith("Approve #142");
      fireEvent.click(within(log).getByRole("button", { name: "Ask Wallie: Retry #131" }));
      expect(onSend).toHaveBeenLastCalledWith("Retry #131");
      // A run that stopped on its budget cannot be retried.
      expect(within(log).queryByRole("button", { name: "Ask Wallie: Retry #128" })).toBeNull();
    });

    it("offers no questions on an archived bot", () => {
      renderView(
        initialBotThreadState(
          page(
            [
              user,
              event(2, "review_ready", "The Plan stage (version 2) of #142 is ready for review."),
            ],
            { bot: { ...bot, status: "archived" } },
          ),
        ),
      );
      expect(screen.getByText("Ready for review")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Ask Wallie/u })).toBeNull();
    });
  });

  describe("waiting on you", () => {
    const failedEvent: BotThreadMessage = {
      id: "e10",
      sequence: 10,
      requestId: "er10",
      turnId: null,
      createdAt: "2026-12-19T09:00:00.000Z",
      view: "session_event",
      event: {
        event: "run_failed",
        sentence: "The Build run of #31 failed.",
        session: {
          id: "b0750000-0000-4000-8000-000000000031",
          number: 31,
          title: "Migrate billing webhooks",
          path: "/w/acme/sessions/31",
        },
        stageName: "Build",
        reason: "run_error",
        artifactId: null,
        clarificationId: null,
      },
    };
    const tray = () => screen.getByRole("group", { name: /waiting on you/u });
    /** The same event, about the session the test cards concern. */
    const sameSession = (): BotThreadMessage =>
      failedEvent.view === "session_event"
        ? {
            ...failedEvent,
            event: {
              ...failedEvent.event,
              session: {
                ...failedEvent.event.session,
                id: approve.card.kind === "session_action" ? approve.card.session.id : "",
              },
            },
          }
        : failedEvent;

    it("lists waiting cards and events above the composer, with a count", () => {
      renderCards([approve, archive, failedEvent]);
      expect(tray()).toHaveAccessibleName("3 waiting on you");
      expect(
        within(tray())
          .getAllByRole("button")
          .map((chip) => chip.textContent),
      ).toEqual(["Approve · #12", "Archive · #31", "Run failed · #31"]);
      // A waiting card about the event's session stands for it.
      cleanup();
      renderCards([approve, sameSession()]);
      expect(tray()).toHaveAccessibleName("1 waiting on you");
      // A card about that session confirmed after the event answers it.
      cleanup();
      renderCards([
        sameSession(),
        testCardMessage(testCard("retry"), 11),
        testResolution(testCardMessage(testCard("retry"), 11).id, "confirmed", 12),
      ]);
      expect(screen.queryByRole("group", { name: /waiting on you/u })).toBeNull();
    });

    it("drops a card from the tray as soon as it is being confirmed", () => {
      renderCards([approve, archive], { cards: { [approve.id]: { phase: "confirming" } } });
      expect(tray()).toHaveAccessibleName("1 waiting on you");
      expect(within(tray()).getByRole("button")).toHaveAccessibleName("Go to Archive #31");
    });

    it("is not shown when nothing waits or the bot is archived", () => {
      renderCards([approve, testResolution(approve.id, "dismissed", 4)]);
      expect(document.querySelector("[data-bot-waiting-tray]")).toBeNull();
      cleanup();
      renderCards([approve], { archived: true });
      expect(document.querySelector("[data-bot-waiting-tray]")).toBeNull();
    });

    it("drops a review the session no longer awaits, and its questions", () => {
      const artifactId = "a0750000-0000-4000-8000-000000000031";
      const review: BotThreadMessage =
        failedEvent.view === "session_event"
          ? {
              ...failedEvent,
              event: {
                ...failedEvent.event,
                event: "review_ready",
                sentence: "The Plan stage (version 2) of #31 is ready for review.",
                stageName: "Plan",
                reason: null,
                artifactId,
              },
            }
          : failedEvent;
      const sessionId = "b0750000-0000-4000-8000-000000000031";
      const show = (reviewArtifactId: string | null) =>
        renderView(
          initialBotThreadState(
            page([user, review], {
              sessionStates: [{ sessionId, reviewArtifactId, pendingClarificationIds: [] }],
            }),
          ),
        );
      show(artifactId);
      expect(tray()).toHaveAccessibleName("1 waiting on you");
      expect(within(tray()).getByRole("button")).toHaveTextContent("Ready for review · #31");
      expect(screen.getByRole("button", { name: "Ask Wallie: Brief me on #31" })).toBeTruthy();
      expect(document.querySelector("[data-bot-session-event='review_ready']")).toHaveAttribute(
        "data-bot-event-waiting",
      );
      cleanup();
      // Approved on the session page: nothing waits, and the notice asks nothing.
      show(null);
      expect(screen.queryByRole("group", { name: /waiting on you/u })).toBeNull();
      const log = screen.getByRole("log", { name: "Conversation with Wallie" });
      const notice = log.querySelector("[data-bot-session-event='review_ready']");
      expect(notice).toHaveTextContent(/Ready for review/u);
      // Its dot goes hollow: the event no longer waits.
      expect(notice).not.toHaveAttribute("data-bot-event-waiting");
      expect(within(log).queryByRole("button", { name: /Brief me|Draft feedback/u })).toBeNull();
    });

    it("moves focus to the card or event a chip names", () => {
      renderCards([approve, failedEvent]);
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      fireEvent.click(within(tray()).getByRole("button", { name: "Go to Approve Plan v2 of #12" }));
      expect(document.activeElement).toHaveAccessibleName("Approve Plan v2");
      expect(document.activeElement?.tagName).toBe("ARTICLE");
      fireEvent.click(
        within(tray()).getByRole("button", {
          name: "Go to Run failed: #31 Migrate billing webhooks",
        }),
      );
      expect(document.activeElement).toHaveAttribute("data-bot-waiting-target", "message-10");
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    });
  });

  describe("read marking", () => {
    function renderSeen(state: BotThreadState) {
      const onSeen = vi.fn();
      const props = {
        canManageWorkspace: true,
        initialNow: "2026-12-19T10:00:00.000Z",
        olderStatus: "idle" as const,
        onConfirmCard: vi.fn(),
        onDismissCard: vi.fn(),
        onDismissPending: vi.fn(),
        onLoadOlder: vi.fn(),
        onRetryCardRecord: vi.fn(),
        onSeen,
        onSend: vi.fn(),
        workspaceSlug: "acme",
      };
      const view = render(<BotChatView {...props} state={state} />);
      return { onSeen, props, view };
    }

    function setVisibility(value: DocumentVisibilityState) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
    }

    afterEach(() => {
      setVisibility("visible");
    });

    it("reports the thread seen on load and when messages arrive at the bottom", () => {
      setVisibility("visible");
      const { onSeen, props, view } = renderSeen(initialBotThreadState(page([user])));
      expect(onSeen).toHaveBeenCalledTimes(1);
      const reply: BotThreadMessage = { ...user, id: "m2", sequence: 2, view: "user", text: "x" };
      view.rerender(<BotChatView {...props} state={initialBotThreadState(page([user, reply]))} />);
      expect(onSeen).toHaveBeenCalledTimes(2);
    });

    it("waits while the tab is hidden and reports when the reader returns", () => {
      setVisibility("hidden");
      const { onSeen } = renderSeen(initialBotThreadState(page([user])));
      expect(onSeen).not.toHaveBeenCalled();
      setVisibility("visible");
      fireEvent(document, new Event("visibilitychange"));
      expect(onSeen).toHaveBeenCalledTimes(1);
    });

    it("waits while the reader is scrolled up and reports when they reach the bottom", () => {
      setVisibility("visible");
      const { onSeen, props, view } = renderSeen(initialBotThreadState(page([user])));
      onSeen.mockClear();
      const scroller = document.querySelector<HTMLElement>("[data-bot-thread-scroller]")!;
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2_000 });
      Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);
      const reply: BotThreadMessage = { ...user, id: "m2", sequence: 2, view: "user", text: "x" };
      view.rerender(<BotChatView {...props} state={initialBotThreadState(page([user, reply]))} />);
      expect(onSeen).not.toHaveBeenCalled();
      scroller.scrollTop = 1_480;
      fireEvent.scroll(scroller);
      expect(onSeen).toHaveBeenCalledTimes(1);
    });
  });
});

describe("BotChatView Try again", () => {
  const failedTurn = (id: string, errorCode: string, extra: Partial<BotTurnView> = {}) =>
    ({
      id,
      status: "failed",
      errorCode,
      errorDetail: null,
      queuedAt: "2026-12-19T09:59:00.000Z",
      retryOfTurnId: null,
      updatedAt: "2026-12-19T10:00:00.000Z",
      ...extra,
    }) satisfies BotTurnView;
  const failureNotice = (errorCode: string): BotThreadMessage => ({
    id: "m2",
    sequence: 2,
    requestId: "r2",
    turnId: "t1",
    createdAt: "2026-12-19T10:00:05.000Z",
    view: "notice",
    notice: {
      kind: errorCode.startsWith("openrouter_key") ? "openrouter_key_required" : "bot_turn_failed",
      errorCode,
      secretName: errorCode.startsWith("openrouter_key") ? "OPENROUTER_API_KEY" : null,
    },
    text: "The model provider did not answer.",
  });
  const failedState = (errorCode = "provider_unavailable") =>
    initialBotThreadState(
      page([user, failureNotice(errorCode)], { turns: [failedTurn("t1", errorCode)] }),
    );

  it("offers Try again on the newest failed turn's notice and calls the handler", () => {
    const onRetryTurn = vi.fn();
    renderView(failedState(), { onRetryTurn });
    const notice = document.querySelector("[data-bot-notice]") as HTMLElement;
    fireEvent.click(within(notice).getByRole("button", { name: "Try again" }));
    expect(onRetryTurn).toHaveBeenCalledWith("t1");
    expect(within(notice).getByText(/Nothing is sent twice/u)).toBeInTheDocument();
  });

  it("offers nothing for a failure that trying again cannot fix", () => {
    renderView(failedState("openrouter_key_missing"), { onRetryTurn: vi.fn() });
    expect(screen.queryByRole("button", { name: /try again/iu })).toBeNull();
  });

  it("offers nothing without a handler", () => {
    renderView(failedState());
    expect(screen.queryByRole("button", { name: /try again/iu })).toBeNull();
  });

  it("disables the button while the request is pending", () => {
    const state = botThreadReducer(failedState(), {
      type: "retry-started",
      turnId: "t1",
      requestId: "q1",
    });
    renderView(state, { onRetryTurn: vi.fn() });
    expect(screen.getByRole("button", { name: "Trying again…" })).toBeDisabled();
  });

  it("keeps the button after a passing failure and says why it did not go through", () => {
    const state = botThreadReducer(failedState(), {
      type: "retry-failed",
      turnId: "t1",
      requestId: "q1",
      error: "network",
    });
    renderView(state, { onRetryTurn: vi.fn() });
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/Check your connection/u);
  });

  it("drops the button after a refusal and explains it", () => {
    const state = botThreadReducer(failedState(), {
      type: "retry-failed",
      turnId: "t1",
      requestId: "q1",
      error: "newer_message",
    });
    renderView(state, { onRetryTurn: vi.fn() });
    expect(screen.queryByRole("button", { name: /try again/iu })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(/newer message/u);
  });

  it("says the turn was tried again once a retry is queued, and shows it working", () => {
    const state = botThreadReducer(failedState(), {
      type: "retry-succeeded",
      turnId: "t1",
      turn: {
        id: "t2",
        status: "queued",
        errorCode: null,
        errorDetail: null,
        queuedAt: "2026-12-19T10:01:00.000Z",
        retryOfTurnId: "t1",
        updatedAt: "2026-12-19T10:01:00.000Z",
      },
    });
    renderView(state, { onRetryTurn: vi.fn() });
    expect(screen.queryByRole("button", { name: /try again/iu })).toBeNull();
    expect(screen.getByText("You asked Wallie to try again.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Wallie: Thinking it through");
  });

  it("offers it only on the newest failed turn", () => {
    const older = failedTurn("t0", "provider_unavailable", {
      queuedAt: "2026-12-19T09:00:00.000Z",
    });
    const olderNotice = {
      ...failureNotice("provider_unavailable"),
      id: "m0",
      sequence: 0,
      turnId: "t0",
    };
    const olderUser = { ...user, id: "m-1", sequence: -1, turnId: "t0" };
    renderView(
      initialBotThreadState(
        page([olderUser, olderNotice, user, failureNotice("provider_unavailable")], {
          turns: [older, failedTurn("t1", "provider_unavailable")],
        }),
      ),
      { onRetryTurn: vi.fn() },
    );
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    const notices = document.querySelectorAll("[data-bot-notice]");
    expect(
      within(notices[1] as HTMLElement).getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });

  it("focuses the composer when the chat is a bot just created", () => {
    const take = vi.fn(() => true);
    renderView(failedState(), { takeComposerFocus: take });
    expect(take).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: /Message Wallie/ })).toHaveFocus();
  });
});

describe("BotChatView conversation layout", () => {
  const turn = (id: string, status: BotTurnView["status"], extra: Partial<BotTurnView> = {}) => ({
    id,
    status,
    errorCode: null,
    errorDetail: null,
    queuedAt: "2026-12-19T10:00:00.000Z",
    retryOfTurnId: null,
    updatedAt: "2026-12-19T10:00:00.000Z",
    ...extra,
  });
  const step = (sequence: number, turnId: string, summary: string): BotThreadMessage => ({
    id: `s${sequence}`,
    sequence,
    requestId: `rs${sequence}`,
    turnId,
    createdAt: "2026-12-19T10:00:10.000Z",
    view: "tool_step",
    step: {
      tool: "list_runs",
      arguments: "number: 131",
      status: "succeeded",
      summary,
      errorCode: null,
    } as Extract<BotThreadMessage, { view: "tool_step" }>["step"],
  });
  const answer = (sequence: number, turnId: string): BotThreadMessage => ({
    id: `a${sequence}`,
    sequence,
    requestId: `ra${sequence}`,
    turnId,
    createdAt: "2026-12-19T10:00:20.000Z",
    view: "bot",
    html: "<p>It timed out.</p>" as Extract<BotThreadMessage, { view: "bot" }>["html"],
  });

  it("gathers a turn's activity and answer under one avatar, name and time", () => {
    renderView(
      initialBotThreadState(
        page([user, step(2, "t1", "Listed the runs of #131"), answer(3, "t1")], {
          turns: [turn("t1", "succeeded")],
        }),
      ),
    );
    const groups = document.querySelectorAll("[data-bot-group]");
    expect(groups).toHaveLength(1);
    const group = groups[0] as HTMLElement;
    expect(group.querySelectorAll("[data-wallie]")).toHaveLength(1);
    expect(within(group).getByText("Wallie")).toBeInTheDocument();
    expect(within(group).getByRole("button", { name: /Listed the runs of #131/u })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(within(group).getByText("It timed out.")).toBeInTheDocument();
    expect(document.querySelector("[data-bot-day]")).not.toBeNull();
  });

  it("shows the latest step as the working line, with a thinking or working avatar", () => {
    renderView(initialBotThreadState(page([user], { turns: [turn("t1", "queued")] })));
    expect(screen.getByRole("status")).toHaveTextContent("Thinking it through");
    expect(
      document.querySelector("[data-bot-group='live'] [data-wallie-mood='thinking']"),
    ).not.toBeNull();
    cleanup();
    renderView(
      initialBotThreadState(
        page(
          [user, step(2, "t1", "Listed the runs of #131"), step(3, "t1", "Read the conversation")],
          {
            turns: [turn("t1", "running")],
          },
        ),
      ),
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Read the conversation");
    expect(status.querySelector(".activity-shimmer")).not.toBeNull();
    expect(
      document.querySelector("[data-bot-group='live'] [data-wallie-mood='working']"),
    ).not.toBeNull();
    // The steps so far open from the working line; nothing is repeated beside it.
    expect(screen.queryByText("Listed the runs of #131")).toBeNull();
    fireEvent.click(within(status).getByRole("button"));
    expect(screen.getByText("Listed the runs of #131")).toBeInTheDocument();
  });

  it("keeps saying the latest step when a session event arrives during the reply", () => {
    const event = {
      id: "e3",
      sequence: 3,
      requestId: "er3",
      turnId: null,
      createdAt: "2026-12-19T10:00:15.000Z",
      view: "session_event",
      event: {
        event: "review_ready",
        sentence: "The Plan stage (version 2) of #142 is ready for review.",
        session: {
          id: "b0750000-0000-4000-8000-000000000001",
          number: 142,
          title: "Fix flaky checkout test",
          path: "/w/acme/sessions/142",
        },
        stageName: "Plan",
        reason: null,
      },
    } as BotThreadMessage;
    renderView(
      initialBotThreadState(
        page([user, step(2, "t1", "Listed the runs of #131"), event], {
          turns: [turn("t1", "running")],
        }),
      ),
    );
    // The live line is last, below the event, and has not gone back to thinking.
    const live = screen.getByRole("status");
    expect(live).toHaveTextContent("Listed the runs of #131");
    expect(live).not.toHaveTextContent("Thinking it through");
    expect(
      document.querySelector("[data-bot-group='live'] [data-wallie-mood='working']"),
    ).not.toBeNull();
    // The steps stay in the group they happened in, shown once.
    expect(screen.getAllByRole("button", { name: /Listed the runs of #131/u })).toHaveLength(1);
  });

  it("keeps the time beside a member's message in reserved space", () => {
    renderView(initialBotThreadState(page([user])));
    const row = document.querySelector("[data-bot-member='sent']") as HTMLElement;
    const time = row.querySelector("[data-bot-member-time]") as HTMLElement;
    expect(time.className).toMatch(/opacity-0/u);
    expect(time.className).toMatch(/group-hover\/member:opacity-100/u);
    expect(time.querySelector("time")).toHaveAttribute("dateTime", user.createdAt);
    // A message is not a tab stop: its time shows while keyboard focus is in the conversation.
    const thread = screen.getByRole("region", { name: "Wallie conversation" });
    expect(thread).toHaveAttribute("tabindex", "0");
    expect(thread.className).toMatch(/group\/thread/u);
    expect(time.className).toMatch(/group-focus-visible\/thread:opacity-100/u);
    expect(time.className).toMatch(/group-has-\[:focus-visible\]\/thread:opacity-100/u);
  });

  it("shows a stopped turn as a quiet marker beside the time, not a problem", () => {
    renderView(
      initialBotThreadState(
        page([user, step(2, "t1", "Listed the runs of #131")], {
          turns: [
            turn("t1", "canceled", {
              errorCode: "stopped_by_member",
              errorDetail: "You stopped this reply.",
            }),
          ],
        }),
      ),
      { onRetryTurn: vi.fn() },
    );
    const group = document.querySelector("[data-bot-group='stopped']") as HTMLElement;
    expect(within(group).getByText("· Stopped")).toBeInTheDocument();
    expect(document.querySelector("[data-bot-notice]")).toBeNull();
    expect(screen.queryByText(/stopped this reply/u)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("puts the jump button in the corner once the reader scrolls up, counting new messages", () => {
    const props = {
      canManageWorkspace: true,
      initialNow: "2026-12-19T10:00:00.000Z",
      olderStatus: "idle" as const,
      onConfirmCard: vi.fn(),
      onDismissCard: vi.fn(),
      onDismissPending: vi.fn(),
      onLoadOlder: vi.fn(),
      onRetryCardRecord: vi.fn(),
      onSend: vi.fn(),
      workspaceSlug: "acme",
    };
    const first = initialBotThreadState(
      page([user, answer(2, "t1")], { turns: [turn("t1", "succeeded")] }),
    );
    const view = render(<BotChatView {...props} state={first} />);
    expect(document.querySelector("[data-bot-jump]")).toBeNull();
    const scroller = document.querySelector<HTMLElement>("[data-bot-thread-scroller]")!;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2_000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
    scroller.scrollTo = vi.fn();
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeInTheDocument();
    const next = initialBotThreadState(
      page([user, answer(2, "t1"), { ...user, id: "m3", sequence: 3 }, answer(4, "t2")], {
        turns: [turn("t1", "succeeded"), turn("t2", "succeeded")],
      }),
    );
    view.rerender(<BotChatView {...props} state={next} />);
    fireEvent.click(screen.getByRole("button", { name: "2 new, jump to latest" }));
    expect(scroller.scrollTo).toHaveBeenCalled();
  });
});

describe("BotChatView thread scroller", () => {
  it("contains its visually hidden text, so a long thread cannot stretch the page", () => {
    render(
      <BotChatView
        canManageWorkspace
        initialNow="2026-12-19T12:00:00.000Z"
        olderStatus="idle"
        onConfirmCard={vi.fn()}
        onDismissCard={vi.fn()}
        onDismissPending={vi.fn()}
        onLoadOlder={vi.fn()}
        onRetryCardRecord={vi.fn()}
        onSend={vi.fn()}
        state={initialBotThreadState(page([user]))}
        workspaceSlug="acme"
      />,
    );
    const scroller = document.querySelector<HTMLElement>("[data-bot-thread-scroller]")!;
    expect(scroller.querySelector(".sr-only")).not.toBeNull();
    // Absolutely positioned text is only clipped by a scroller that positions it.
    expect(scroller).toHaveClass("relative", "overflow-y-auto");
  });
});

describe("BotChatView Stop", () => {
  const running = () =>
    initialBotThreadState(
      page([user], {
        turns: [
          {
            id: "t1",
            status: "running",
            errorCode: null,
            errorDetail: null,
            queuedAt: "2026-12-19T10:00:00.000Z",
            retryOfTurnId: null,
            updatedAt: "2026-12-19T10:00:00.000Z",
          },
        ],
      }),
    );

  it("turns Send into Stop while a reply is in progress and nothing is typed", () => {
    const onStop = vi.fn();
    const { composer } = renderView(running(), { onStop });
    fireEvent.click(screen.getByRole("button", { name: "Stop replying" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    fireEvent.change(composer, { target: { value: "one more thing" } });
    expect(screen.queryByRole("button", { name: "Stop replying" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("keeps Send for any draft Enter would send, and Stop for one it would not", () => {
    const onStop = vi.fn();
    const { composer } = renderView(running(), { onStop });
    // A no-break space is text to the server, so the button sends it as Enter does.
    fireEvent.change(composer, { target: { value: "\u00a0" } });
    expect(screen.queryByRole("button", { name: "Stop replying" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    fireEvent.change(composer, { target: { value: " \n\t" } });
    expect(screen.getByRole("button", { name: "Stop replying" })).toBeInTheDocument();
  });

  it("stops on Escape in the composer", () => {
    const onStop = vi.fn();
    const { composer } = renderView(running(), { onStop });
    fireEvent.keyDown(composer, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("offers no Stop without a handler or once the reply is done", () => {
    renderView(running());
    expect(screen.queryByRole("button", { name: "Stop replying" })).toBeNull();
    cleanup();
    renderView(initialBotThreadState(page([user], { turns: [] })), { onStop: vi.fn() });
    // The newest message's turn before any read: still stoppable.
    expect(screen.getByRole("button", { name: "Stop replying" })).toBeInTheDocument();
  });

  it("keeps Stop while its request is out and says it is stopping", () => {
    const pending = botThreadReducer(running(), { type: "stop-started", turnId: "t1" });
    const onStop = vi.fn();
    renderView(pending, { onStop });
    const button = screen.getByRole("button", { name: "Stopping the reply" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
    expect(onStop).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Stopping…");
  });

  it("says inline, not in a toast, when Stop did not go through", () => {
    const failed = botThreadReducer(running(), {
      type: "stop-failed",
      turnId: "t1",
      error: "network",
    });
    renderView(failed, { onStop: vi.fn() });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Wallie wasn’t stopped. Check your connection and try again.",
    );
    expect(screen.getByRole("button", { name: "Stop replying" })).toBeInTheDocument();
  });
});

describe("BotChatView archived", () => {
  const archivedBot = { ...bot, isDefault: false, name: "Old triage", status: "archived" } as const;

  it("lets the bot sleep on an empty thread and unarchives from the note", async () => {
    let resolve: (value: string | null) => void = () => undefined;
    const onUnarchive = vi.fn(() => new Promise<string | null>((done) => (resolve = done)));
    renderView(initialBotThreadState({ ...page([]), bot: archivedBot }), { onUnarchive });
    expect(
      document.querySelector("[data-bot-empty='archived'] [data-wallie-mood='sleeping']"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: BOT_STARTER_PROMPTS[0] })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(onUnarchive).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Unarchiving…" })).toBeDisabled();
    resolve("This bot isn’t available any more. Reload the page.");
    expect(await screen.findByRole("alert")).toHaveTextContent("isn’t available any more");
  });
});

describe("BotChatView header", () => {
  const custom = {
    ...bot,
    id: "research",
    isDefault: false,
    name: "Research",
    job: "Digs into failed runs\nand says why.",
    look: "sparky",
    color: "orange",
  } as const;
  const header = () => document.querySelector("[data-bot-header]") as HTMLElement;
  const queued: BotTurnView = {
    id: "t1",
    status: "queued",
    errorCode: null,
    errorDetail: null,
    queuedAt: "2026-12-19T10:00:00.000Z",
    retryOfTurnId: null,
    updatedAt: "2026-12-19T10:00:00.000Z",
  };

  it("names the bot and shows its whole job on one line, cut by CSS", () => {
    renderView(initialBotThreadState({ ...page([user]), bot: custom }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Research$/u);
    const job = header().querySelector("[data-bot-job]") as HTMLElement;
    expect(job).toHaveTextContent("Digs into failed runs and says why.");
    expect(job).toHaveClass("truncate");
    expect(within(header()).queryByText("Archived")).toBeNull();
  });

  it("keeps a short line for a bot without a job", () => {
    renderView(initialBotThreadState(page([user])));
    expect(header().querySelector("[data-bot-job]")).toHaveTextContent(
      "Keeps an eye on your sessions",
    );
    cleanup();
    renderView(initialBotThreadState({ ...page([user]), bot: { ...custom, job: "  " } }));
    expect(header().querySelector("[data-bot-job]")).toHaveTextContent(
      "Your own assistant in this workspace",
    );
  });

  it("tags an archived bot and lets its avatar sleep", () => {
    renderView(initialBotThreadState({ ...page([user]), bot: { ...custom, status: "archived" } }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("ResearchArchived");
    expect(header().querySelector("[data-bot-archived-tag]")).toHaveTextContent("Archived");
    expect(
      header().querySelector("[data-bot-header-avatar] [data-wallie-mood='sleeping']"),
    ).not.toBeNull();
  });

  it("shows the avatar working while a turn is queued or running", () => {
    renderView(initialBotThreadState(page([user], { turns: [queued] })));
    const avatar = header().querySelector("[data-bot-header-avatar]") as HTMLElement;
    expect(avatar).toHaveAttribute("data-bot-header-avatar", "working");
    expect(avatar).toHaveAttribute("data-wallie-poke");
    cleanup();
    // An answered thread: the newest message's turn has succeeded.
    renderView(
      initialBotThreadState(page([user], { turns: [{ ...queued, status: "succeeded" }] })),
    );
    expect(header().querySelector("[data-bot-header-avatar]")).toHaveAttribute(
      "data-bot-header-avatar",
      "idle",
    );
  });

  it("says the bot is private to the member, with the reason for assistive tech", () => {
    renderView(initialBotThreadState(page([user])));
    const note = header().querySelector("[data-bot-private]") as HTMLElement;
    expect(note).toHaveTextContent(
      "Private to you. Only you can see this bot and its conversation.",
    );
    expect(note).toHaveAttribute("tabindex", "0");
  });

  it("toggles the Details panel from the header", () => {
    const onToggleDetails = vi.fn();
    renderView(initialBotThreadState(page([user])), { onToggleDetails });
    const button = screen.getByRole("button", { name: "Wallie details" });
    expect(button).toHaveTextContent("Details");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveAttribute("data-bot-details-trigger");
    fireEvent.click(button);
    expect(onToggleDetails).toHaveBeenCalledOnce();
    cleanup();
    renderView(initialBotThreadState(page([user])), { detailsOpen: true, onToggleDetails });
    expect(screen.getByRole("button", { name: "Wallie details" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("offers no Details button without a handler, and no other header controls", () => {
    renderView(initialBotThreadState(page([user])));
    expect(screen.queryByRole("button", { name: "Wallie details" })).toBeNull();
    expect(within(header()).queryAllByRole("button")).toHaveLength(0);
  });
});

describe("BotChatView reply stream", () => {
  const T = "11111111-1111-4111-8111-111111111111";
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const question: BotThreadMessage = { ...user, turnId: T, text: "Why?" };
  const runningTurn: BotTurnView = {
    id: T,
    status: "running",
    errorCode: null,
    errorDetail: null,
    queuedAt: "2026-12-19T10:00:00.000Z",
    retryOfTurnId: null,
    updatedAt: "2026-12-19T10:00:00.000Z",
  };
  const streaming = (text: string) =>
    botThreadReducer(initialBotThreadState(page([question], { turns: [runningTurn] })), {
      type: "reply-delta",
      delta: { turnId: T, attemptId: A, step: 0, offset: 0, text },
    });
  const answer: BotThreadMessage = {
    id: "a2",
    sequence: 2,
    requestId: "r2",
    turnId: T,
    createdAt: "2026-12-19T10:00:20.000Z",
    view: "bot",
    html: "<p>It <strong>timed</strong> out.</p>" as Extract<
      BotThreadMessage,
      { view: "bot" }
    >["html"],
  };

  function view(state: BotThreadState, onStop?: () => void) {
    const props = {
      canManageWorkspace: true,
      initialNow: "2026-12-19T10:00:00.000Z",
      olderStatus: "idle" as const,
      onConfirmCard: vi.fn(),
      onDismissCard: vi.fn(),
      onDismissPending: vi.fn(),
      onLoadOlder: vi.fn(),
      onRetryCardRecord: vi.fn(),
      onSend: vi.fn(),
      onStop,
      workspaceSlug: "acme",
    };
    const result = render(<BotChatView {...props} state={state} />);
    return (next: BotThreadState) => result.rerender(<BotChatView {...props} state={next} />);
  }

  it("shows the reply where the answer goes, with a caret, instead of the working line", () => {
    view(streaming("It **timed** <b>out</b>"));
    const group = document.querySelector("[data-bot-group='live']") as HTMLElement;
    const text = group.querySelector("[data-bot-stream]") as HTMLElement;
    expect(text).toHaveTextContent("It timed <b>out</b>");
    expect(text.querySelector("strong")).toHaveTextContent("timed");
    expect(text.querySelector("b")).toBeNull();
    expect(text.querySelector("[data-bot-stream-caret]")).toHaveAttribute("aria-hidden", "true");
    expect(group.querySelector("[data-wallie-mood='working']")).not.toBeNull();
    // Each delta is not announced: no live region around the text.
    expect(screen.queryByRole("status")).toBeNull();
    expect(text.closest("[aria-live]")).toHaveAttribute("aria-live", "off");
  });

  it("hands over to the stored answer in the same group, once", () => {
    const rerender = view(streaming("It timed"));
    const group = document.querySelector("[data-bot-group]");
    rerender(
      botThreadReducer(streaming("It timed"), {
        type: "newer-loaded",
        page: page([answer], {
          turns: [{ ...runningTurn, status: "succeeded", updatedAt: "2026-12-19T10:00:21.000Z" }],
        }),
      }),
    );
    expect(document.querySelector("[data-bot-stream]")).toBeNull();
    expect(document.querySelector("[data-bot-group]")).toBe(group);
    expect(screen.getAllByText(/timed/u)).toHaveLength(1);
    expect(group?.querySelector(".artifact-content strong")).toHaveTextContent("timed");
  });

  it("hides the text as soon as Stop is pressed", () => {
    const rerender = view(streaming("It timed"), vi.fn());
    expect(document.querySelector("[data-bot-stream]")).not.toBeNull();
    rerender(botThreadReducer(streaming("It timed"), { type: "stop-started", turnId: T }));
    expect(document.querySelector("[data-bot-stream]")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Stopping…");
  });

  it("shows the working line as before when no stream arrives (or its channel failed)", () => {
    view(initialBotThreadState(page([question], { turns: [runningTurn] })));
    expect(document.querySelector("[data-bot-stream]")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Thinking it through");
  });
});
