// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BotChatView, BOT_STARTER_PROMPTS } from "./bot-chat-view";
import type { BotThreadMessage, BotThreadPage } from "./bot-thread-contracts";
import { initialBotThreadState, type BotThreadState } from "./bot-thread-state";

afterEach(cleanup);

const bot = { id: "bot", name: "Wallie", status: "active" } as const;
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

function renderView(state: BotThreadState, props: { canManageWorkspace?: boolean } = {}) {
  const onSend = vi.fn();
  render(
    <BotChatView
      canManageWorkspace={props.canManageWorkspace ?? true}
      initialNow="2026-12-19T10:00:00.000Z"
      olderStatus="idle"
      onDismissPending={vi.fn()}
      onLoadOlder={vi.fn()}
      onSend={onSend}
      state={state}
      workspaceSlug="acme"
    />,
  );
  return { onSend, composer: screen.getByRole("textbox", { name: "Message Wallie" }) };
}

describe("BotChatView", () => {
  it("fills the composer from a starter prompt on a new thread", () => {
    const { composer } = renderView(initialBotThreadState(page([])));
    fireEvent.click(screen.getByRole("button", { name: BOT_STARTER_PROMPTS[0] }));
    expect(composer).toHaveValue(BOT_STARTER_PROMPTS[0]);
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
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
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
    expect(screen.getByRole("status")).toHaveTextContent("Wallie will reply shortly…");
  });

  it("shows a failed turn's detail as plain text", () => {
    renderView(
      initialBotThreadState(
        page([user], {
          turns: [
            {
              id: "t1",
              status: "failed",
              errorCode: "model_error",
              errorDetail: "<img src=x onerror=alert(1)>",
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

  it.each([
    [true, "link"],
    [false, "text"],
  ])("tells a viewer who can manage the workspace (%s) how to add the key", (canManage, kind) => {
    renderView(
      initialBotThreadState(
        page([user], {
          turns: [
            {
              id: "t1",
              status: "failed",
              errorCode: "openrouter_key_missing",
              errorDetail: null,
              updatedAt: "2026-12-19T10:00:00.000Z",
            },
          ],
        }),
      ),
      { canManageWorkspace: canManage },
    );
    expect(screen.getByText("Wallie needs an OpenRouter API key to reply.")).toBeInTheDocument();
    const link = screen.queryByRole("link", { name: "Workspace → Integrations" });
    if (kind === "link") expect(link).toHaveAttribute("href", "/w/acme/workspace/integrations");
    else {
      expect(link).toBeNull();
      expect(screen.getByText(/Ask a workspace owner/u)).toBeInTheDocument();
    }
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
        onLoadOlder={vi.fn()}
        onSend={onSend}
        state={state}
        workspaceSlug="acme"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onSend).toHaveBeenCalledWith("again", "req");
  });

  it("disables the composer for an archived bot", () => {
    const { composer } = renderView(
      initialBotThreadState({ ...page([user]), bot: { ...bot, status: "archived" } }),
    );
    expect(composer).toBeDisabled();
    expect(screen.getByText(/Wallie is archived/u)).toBeInTheDocument();
  });
});
