// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { testCard, testCardMessage } from "./bot-card.fixtures";
import { BotChat } from "./bot-chat";
import type { BotThreadMessage, BotThreadPage } from "./bot-thread-contracts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const threadPage = (bot: Partial<BotThreadPage["bot"]> = {}): BotThreadPage => ({
  bot: {
    id: "b0730000-0000-4000-8000-0000000000d1",
    name: "Wallie",
    status: "active",
    isDefault: true,
    job: "",
    look: "classic",
    color: "indigo",
    ...bot,
  },
  messages: [],
  turns: [],
  hasOlder: false,
  hasMoreNewer: false,
});

function renderChat(initialPage: BotThreadPage) {
  return render(
    <BotChat
      canManageWorkspace
      initialNow={new Date().toISOString()}
      initialPage={initialPage}
      workspaceSlug="acme"
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("a card whose action was started by a page that never saw the answer", () => {
  const recorded: unknown[] = [];
  let actionRequests = 0;

  beforeEach(() => {
    recorded.length = 0;
    actionRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/phase-action")) {
          // The request reaches the server; its answer never reaches the page.
          actionRequests++;
          return new Promise<Response>(() => {});
        }
        if (url.endsWith("/resolution")) {
          recorded.push(JSON.parse(String(init?.body)));
          return Response.json({ code: "already_resolved" }, { status: 409 });
        }
        return Response.json(threadPage());
      }),
    );
  });

  const withCard = (card: BotThreadMessage) => ({ ...threadPage(), messages: [card] });
  async function confirmAndReload(page: BotThreadPage) {
    const first = renderChat(page);
    fireEvent.click(screen.getByRole("button", { name: /^Approve/u }));
    await waitFor(() => expect(actionRequests).toBe(1));
    first.unmount();
    renderChat(page);
  }

  it("records unconfirmed, not dismissed, when it is then dismissed", async () => {
    await confirmAndReload(withCard(testCardMessage(testCard("approve"))));
    fireEvent.click(screen.getByRole("button", { name: /^Dismiss/u }));
    await waitFor(() => expect(recorded).toHaveLength(1));
    expect(recorded[0]).toEqual({ outcome: "failed", resultCode: "unconfirmed" });
    expect(actionRequests).toBe(1);
  });

  it("records unconfirmed, not expired, when it is confirmed again just as it expires", async () => {
    const expiresAt = new Date(Date.now() + 1_500).toISOString();
    const message = testCardMessage({ ...testCard("approve"), expiresAt });
    await confirmAndReload(withCard(message));
    const approve = screen.getByRole("button", { name: /^Approve/u });
    await waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(expiresAt)), {
      timeout: 3_000,
    });
    fireEvent.click(approve);
    await waitFor(() => expect(recorded).toHaveLength(1));
    expect(recorded[0]).toEqual({ outcome: "failed", resultCode: "unconfirmed" });
    expect(actionRequests).toBe(1);
  });

  it("records dismissed when no action was started", async () => {
    renderChat(withCard(testCardMessage(testCard("approve"))));
    fireEvent.click(screen.getByRole("button", { name: /^Dismiss/u }));
    await waitFor(() => expect(recorded).toHaveLength(1));
    expect(recorded[0]).toEqual({ outcome: "dismissed", resultCode: null });
  });
});
