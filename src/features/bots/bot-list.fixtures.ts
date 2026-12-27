import { act } from "@testing-library/react";
import { vi } from "vitest";

import type { BotListEntry } from "./bot-management-contracts";
import type { BotUnreadSnapshot, BotUnreadSubscription } from "./bot-unread-subscription";

export const testBotId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

/** An active bot named `Bot <n>` that nobody has talked to yet. */
export const testBotEntry = (n: number, patch: Partial<BotListEntry> = {}): BotListEntry => ({
  id: testBotId(n),
  name: `Bot ${n}`,
  isDefault: false,
  status: "active",
  unread: 0,
  lastActivityAt: null,
  job: "",
  look: "classic",
  color: "indigo",
  preview: null,
  hasActiveTurn: false,
  ...patch,
});

/** What the bots' avatars ask of the browser and jsdom lacks. */
export function stubAvatarObservers() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

/** The shared unread subscription, showing whatever snapshot was published last. */
export function fakeBotSubscription(snapshot: BotUnreadSnapshot) {
  let current = snapshot;
  const listeners = new Set<() => void>();
  const value: BotUnreadSubscription = {
    workspaceId: "w1",
    workspaceSlug: "acme",
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => current,
    getServerSnapshot: () => current,
    reportVerifiedUnread: vi.fn(),
    refresh: vi.fn(),
    start: () => () => {},
  };
  return {
    value,
    publish(next: BotUnreadSnapshot) {
      current = next;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}
