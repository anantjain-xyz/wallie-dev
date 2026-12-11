// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  InboxPendingProvider,
  useOptionalPendingInbox,
  usePendingInbox,
} from "./inbox-pending-context";
import type { PendingInboxSnapshot, PendingInboxSubscription } from "./pending-inbox-subscription";

const createPendingInboxSubscription = vi.hoisted(() => vi.fn());

vi.mock("./pending-inbox-subscription", async (original) => ({
  ...(await original<typeof import("./pending-inbox-subscription")>()),
  createPendingInboxSubscription,
}));

function fakeSubscription(snapshot: PendingInboxSnapshot) {
  const listeners = new Set<() => void>();
  const subscription: PendingInboxSubscription = {
    dispose: vi.fn(),
    getServerSnapshot: () => snapshot,
    getSnapshot: () => snapshot,
    reportVerifiedCounts: vi.fn(),
    start: vi.fn(() => () => {}),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return subscription;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("InboxPendingProvider", () => {
  it("shares the subscription snapshot and starts it once", () => {
    const subscription = fakeSubscription({
      counts: { clarification: 0, review: 2 },
      status: "ready",
      total: 2,
    });
    createPendingInboxSubscription.mockReturnValue(subscription);

    function Probe() {
      const { status, total } = usePendingInbox();
      return <span>{`${status}:${total}`}</span>;
    }

    render(
      <InboxPendingProvider memberId="member" workspaceId="workspace">
        <Probe />
      </InboxPendingProvider>,
    );

    expect(screen.getByText("ready:2")).toBeVisible();
    expect(createPendingInboxSubscription).toHaveBeenCalledWith({
      config: null,
      memberId: "member",
      workspaceId: "workspace",
    });
    expect(subscription.start).toHaveBeenCalledOnce();
  });

  it("returns null outside a provider for optional consumers", () => {
    function Probe() {
      return <span>{useOptionalPendingInbox() ? "present" : "absent"}</span>;
    }
    render(<Probe />);
    expect(screen.getByText("absent")).toBeVisible();
  });
});
