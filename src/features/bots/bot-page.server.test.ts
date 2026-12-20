import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  readBotThread: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`NEXT_REDIRECT ${path}`);
  },
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: mocks.context,
}));
vi.mock("./bot-thread.server", () => ({ readBotThread: mocks.readBotThread }));
vi.mock("./bot-chat", () => ({ BotChat: () => null }));

import { BotPageContent } from "./bot-page.server";

const DEFAULT_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const listRow = (id: string, name: string, isDefault: boolean) => ({
  bot_id: id,
  name,
  is_default: isDefault,
  status: "active",
  unread: 0,
  last_read_sequence: 0,
  last_message_sequence: 0,
  last_activity_at: null,
  created_at: "2026-12-20T00:00:00.000Z",
});

function page(id: string, isDefault: boolean) {
  return {
    bot: { id, name: isDefault ? "Wallie" : "Research", status: "active", isDefault },
    messages: [],
    turns: [],
    hasOlder: false,
    hasMoreNewer: false,
  };
}

let rpc: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  rpc = vi.fn(async (name: string) =>
    name === "ensure_my_bot"
      ? { data: { id: DEFAULT_ID }, error: null }
      : {
          data: [listRow(DEFAULT_ID, "Wallie", true), listRow(OTHER_ID, "Research", false)],
          error: null,
        },
  );
  mocks.context.mockResolvedValue({
    currentMember: { is_active: true, kind: "human" },
    supabase: { rpc },
    workspace: { id: "w1", slug: "acme" },
  });
});

function chatProps(element: unknown) {
  expect(isValidElement(element)).toBe(true);
  const child = (element as ReactElement<{ children: ReactElement<Record<string, unknown>> }>).props
    .children;
  return child.props;
}

describe("BotPageContent", () => {
  it("opens the default bot at /wallie through ensure_my_bot, with the bot list", async () => {
    mocks.readBotThread.mockResolvedValue(page(DEFAULT_ID, true));
    const props = chatProps(await BotPageContent({ workspaceSlug: "acme" }));
    expect(rpc).toHaveBeenCalledWith("ensure_my_bot", { p_workspace_id: "w1" });
    expect(mocks.readBotThread).toHaveBeenCalledWith(
      expect.objectContaining({ botId: DEFAULT_ID }),
    );
    expect(props.workspaceId).toBe("w1");
    expect((props.initialBots as { name: string }[]).map(({ name }) => name)).toEqual([
      "Wallie",
      "Research",
    ]);
  });

  it("opens another bot by id without provisioning anything", async () => {
    mocks.readBotThread.mockResolvedValue(page(OTHER_ID, false));
    const props = chatProps(await BotPageContent({ botId: OTHER_ID, workspaceSlug: "acme" }));
    expect(rpc).not.toHaveBeenCalledWith("ensure_my_bot", expect.anything());
    // The viewer's own bot in another workspace must not open under this one.
    expect(mocks.readBotThread).toHaveBeenCalledWith(
      expect.objectContaining({ botId: OTHER_ID, workspaceId: "w1" }),
    );
    expect((props.initialPage as { bot: { id: string } }).bot.id).toBe(OTHER_ID);
  });

  it("is a 404 for a malformed id before reading anything", async () => {
    await expect(BotPageContent({ botId: "nope", workspaceSlug: "acme" })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(mocks.context).not.toHaveBeenCalled();
  });

  it("is a 404 for a bot RLS hides (another member's, or none)", async () => {
    mocks.readBotThread.mockResolvedValue(null);
    await expect(BotPageContent({ botId: OTHER_ID, workspaceSlug: "acme" })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
  });

  it("redirects the default bot's id to /wallie, its one address", async () => {
    mocks.readBotThread.mockResolvedValue(page(DEFAULT_ID, true));
    await expect(BotPageContent({ botId: DEFAULT_ID, workspaceSlug: "acme" })).rejects.toThrow(
      "NEXT_REDIRECT /w/acme/wallie",
    );
  });

  it("is a 404 for agents and inactive members", async () => {
    mocks.context.mockResolvedValue({
      currentMember: { is_active: true, kind: "agent" },
      supabase: { rpc },
      workspace: { id: "w1", slug: "acme" },
    });
    await expect(BotPageContent({ workspaceSlug: "acme" })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("still opens the thread without a switcher when the list fails", async () => {
    mocks.readBotThread.mockResolvedValue(page(DEFAULT_ID, true));
    rpc.mockImplementation(async (name: string) =>
      name === "ensure_my_bot"
        ? { data: { id: DEFAULT_ID }, error: null }
        : { data: null, error: { code: "XX000", message: "boom" } },
    );
    const props = chatProps(await BotPageContent({ workspaceSlug: "acme" }));
    expect(props.initialBots).toBeNull();
  });
});
