// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BotUnreadProvider, useOptionalBotUnread } from "./bot-unread-context";
import type { BotUnreadSnapshot } from "./bot-unread-subscription";

const mocks = vi.hoisted(() => ({
  config: { publishableKey: "key", url: "https://supabase.test" },
  create: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("@/lib/supabase/public-config-provider", () => ({
  useSupabasePublicConfig: () => mocks.config,
}));
vi.mock("./bot-unread-subscription", () => ({ createBotUnreadSubscription: mocks.create }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function Probe() {
  const unread = useOptionalBotUnread();
  return <p>{unread ? `${unread.status}:${unread.unread ?? "-"}` : "none"}</p>;
}

describe("BotUnreadProvider", () => {
  it("loads the subscription after rendering and stops it on unmount", async () => {
    const snapshot: BotUnreadSnapshot = { status: "ready", bots: [], unread: 4 };
    mocks.create.mockReturnValue({
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      getServerSnapshot: () => snapshot,
      reportVerifiedUnread: vi.fn(),
      refresh: vi.fn(),
      start: () => mocks.stop,
      dispose: vi.fn(),
    });
    const view = render(
      <BotUnreadProvider memberId="m" workspaceId="w" workspaceSlug="acme">
        <Probe />
      </BotUnreadProvider>,
    );
    expect(screen.getByText("none")).toBeInTheDocument();
    expect(await screen.findByText("ready:4")).toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ memberId: "m", workspaceId: "w" }),
    );
    view.unmount();
    expect(mocks.stop).toHaveBeenCalledOnce();
  });

  it("is absent outside a provider", () => {
    render(<Probe />);
    expect(screen.getByText("none")).toBeInTheDocument();
  });
});
