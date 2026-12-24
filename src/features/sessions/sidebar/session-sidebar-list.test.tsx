// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionWriteResponseError } from "@/features/sessions/write-outcome";

import { SessionSidebarContext } from "./session-sidebar-context";
import {
  RECENTS_PREVIEW,
  recentsCollapsedKey,
  SessionSidebarList,
  SessionSidebarView,
} from "./session-sidebar-list";
import { SessionSidebarNav } from "./session-sidebar-nav";
import type { SidebarSession, SidebarSessionList } from "./session-sidebar-order";
import { createSessionSidebarSubscription } from "./session-sidebar-subscription";

const navigation = vi.hoisted(() => ({ pathname: "/w/acme/sessions/2", refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn(), refresh: navigation.refresh }),
}));

const toasts = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("@/components/ui/toast", async (original) => ({
  ...(await original<typeof import("@/components/ui/toast")>()),
  useOptionalToast: () => ({ dismissToast: vi.fn(), pushToast: toasts.push }),
}));

const client = vi.hoisted(() => ({
  archiveSessionFromClient: vi.fn(),
  pinSessionFromClient: vi.fn(),
  unarchiveSessionFromClient: vi.fn(),
  unpinSessionFromClient: vi.fn(),
}));
vi.mock("@/features/sessions/client", async (original) => ({
  ...(await original<typeof import("@/features/sessions/client")>()),
  ...client,
}));

beforeAll(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
});

function session(
  n: number,
  updatedAt: string,
  patch: Partial<SidebarSession> = {},
): SidebarSession {
  return {
    factoryId: "f",
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    number: n,
    phaseStatus: "awaiting_review",
    pinnedAt: null,
    title: `Session ${n}`,
    updatedAt,
    ...patch,
  };
}

const s1 = session(1, "2026-12-23T10:00:00Z");
const s2 = session(2, "2026-12-23T11:00:00Z", {
  title: "Set up Apple TestFlight credentials for the release pipeline",
});
const s3 = session(3, "2026-12-23T09:00:00Z", { pinnedAt: "2026-12-22T09:00:00Z" });
const s4 = session(4, "2026-12-23T08:00:00Z", { phaseStatus: "in_progress" });

async function mount(list: SidebarSessionList) {
  const subscription = createSessionSidebarSubscription({
    config: null,
    fetchPage: async () => list,
    workspaceId: "w",
    workspaceSlug: "acme",
  });
  subscription.start();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_100);
  });
  const view = render(
    <OverlayProvider>
      <SessionSidebarContext.Provider value={subscription}>
        <SessionSidebarList workspace={{ id: "w", slug: "acme" }} />
      </SessionSidebarContext.Provider>
    </OverlayProvider>,
  );
  return { subscription, view };
}

const LIST: SidebarSessionList = { hasMore: false, pinned: [s3], recent: [s2, s1, s4] };
const rowTitles = (name: string) =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("link")
    .map((link) => link.textContent);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  client.pinSessionFromClient.mockResolvedValue({
    pinnedAt: "2026-12-23T13:00:00Z",
    sessionId: s1.id,
  });
  client.unpinSessionFromClient.mockResolvedValue({ pinnedAt: null, sessionId: s3.id });
  client.archiveSessionFromClient.mockResolvedValue({
    archivedAt: "2026-12-23T13:00:00Z",
    id: s1.id,
    phaseStatus: "awaiting_review",
    updatedAt: "2026-12-23T13:00:00Z",
  });
  client.unarchiveSessionFromClient.mockResolvedValue({
    archivedAt: null,
    id: s1.id,
    phaseStatus: "awaiting_review",
    updatedAt: "2026-12-23T13:00:01Z",
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  navigation.pathname = "/w/acme/sessions/2";
});

describe("SessionSidebarNav", () => {
  it("holds the place with skeleton rows until the list loads", () => {
    const { container } = render(<SessionSidebarNav workspace={{ id: "w", slug: "acme" }} />);
    expect(container.firstElementChild).toHaveClass("ui-session-skeleton");
  });
});

describe("SessionSidebarList", () => {
  it("lists Pinned above Recents, links each row and marks the current one", async () => {
    await mount(LIST);
    expect(rowTitles("Pinned")).toEqual(["Session 3"]);
    expect(rowTitles("Recents")).toEqual([s2.title, "Session 1", "Session 4"]);
    const current = screen.getByRole("link", { name: s2.title });
    expect(current).toHaveAttribute("href", "/w/acme/sessions/2");
    expect(current).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Session 1" })).not.toHaveAttribute("aria-current");
  });

  it("labels each row's actions with the session number", async () => {
    await mount(LIST);
    expect(screen.getByRole("button", { name: "Unpin session #3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pin session #1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Archive session #1" })).toBeInTheDocument();
    // The buttons sit beside the link, never inside it, so a click cannot open the session.
    const pin = screen.getByRole("button", { name: "Pin session #1" });
    expect(pin.closest("a")).toBeNull();
  });

  it("pins at once and keeps the pin when the server agrees", async () => {
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Pin session #1" }));
    expect(rowTitles("Pinned")).toEqual(["Session 1", "Session 3"]);
    expect(client.pinSessionFromClient).toHaveBeenCalledWith({ sessionId: s1.id });
    expect(screen.getByRole("button", { name: "Unpin session #1" })).toBeInTheDocument();
  });

  it("puts a failed pin back and says so", async () => {
    client.pinSessionFromClient.mockRejectedValue(new Error("offline"));
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Pin session #1" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(rowTitles("Pinned")).toEqual(["Session 3"]);
    expect(toasts.push).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not pin session #1.", tone: "danger" }),
    );
  });

  it("says why a pin past the cap was refused", async () => {
    client.pinSessionFromClient.mockRejectedValue(new SessionWriteResponseError(409, "pin_limit"));
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Pin session #1" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(rowTitles("Pinned")).toEqual(["Session 3"]);
    expect(toasts.push).toHaveBeenCalledWith(
      expect.objectContaining({
        description: "You can pin up to 50 sessions. Unpin one first.",
        title: "Could not pin session #1.",
      }),
    );
  });

  it("unpins back into Recents", async () => {
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Unpin session #3" }));
    expect(screen.queryByRole("list", { name: "Pinned" })).toBeNull();
    expect(rowTitles("Recents")).toEqual([s2.title, "Session 1", "Session 3", "Session 4"]);
    expect(client.unpinSessionFromClient).toHaveBeenCalledWith({ sessionId: s3.id });
  });

  it("archives with Undo, and Undo brings the row back", async () => {
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Archive session #1" }));
    expect(rowTitles("Recents")).toEqual([s2.title, "Session 4"]);
    await act(async () => {
      await Promise.resolve();
    });
    const toast = toasts.push.mock.calls.at(-1)![0];
    expect(toast).toMatchObject({ title: "Archived session #1", action: { label: "Undo" } });
    // The open page (such as the Sessions list) re-reads, so the archived row leaves it too.
    expect(navigation.refresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      toast.action.onClick();
      await Promise.resolve();
    });
    expect(client.unarchiveSessionFromClient).toHaveBeenCalledWith({
      expectedArchivedAt: "2026-12-23T13:00:00Z",
      sessionId: s1.id,
    });
    expect(rowTitles("Recents")).toEqual([s2.title, "Session 1", "Session 4"]);
    expect(navigation.refresh).toHaveBeenCalledTimes(2);
  });

  it("does not re-read the open page when the archive fails", async () => {
    client.archiveSessionFromClient.mockRejectedValue(new SessionWriteResponseError(403));
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Archive session #1" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(rowTitles("Recents")).toEqual([s2.title, "Session 1", "Session 4"]);
    expect(navigation.refresh).not.toHaveBeenCalled();
  });

  it("asks before archiving a session whose work is still running", async () => {
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Archive session #4" }));
    expect(client.archiveSessionFromClient).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Archive session" }));
    expect(client.archiveSessionFromClient).toHaveBeenCalledWith({ sessionId: s4.id });
  });

  it("collapses the list and remembers it per workspace", async () => {
    await mount(LIST);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const toggle = screen.getByRole("button", { name: "Session list" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Recents" })).toBeNull();
    expect(window.localStorage.getItem(recentsCollapsedKey("acme"))).toBe("1");
    await user.click(toggle);
    expect(window.localStorage.getItem(recentsCollapsedKey("acme"))).toBeNull();
  });

  it("previews recents; Show more reveals the loaded ones and Show less hides them", async () => {
    const recent = Array.from({ length: RECENTS_PREVIEW + 2 }, (_, index) =>
      session(50 - index, `2026-12-23T07:${String(50 - index).padStart(2, "0")}:00Z`),
    );
    await mount({ hasMore: false, pinned: [], recent });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    expect(rowTitles("Recents")).toHaveLength(RECENTS_PREVIEW);
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(rowTitles("Recents")).toHaveLength(recent.length);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show less" }));
    expect(rowTitles("Recents")).toHaveLength(RECENTS_PREVIEW);
  });

  it("loads the next page once every loaded recent shows", () => {
    const onLoadMore = vi.fn();
    render(
      <OverlayProvider>
        <SessionSidebarView
          collapsed={false}
          list={{ ...LIST, hasMore: true }}
          loadingMore={false}
          loadMoreFailed={false}
          onArchive={vi.fn()}
          onLoadMore={onLoadMore}
          onToggleCollapsed={vi.fn()}
          onTogglePin={vi.fn()}
          pathname="/w/acme/inbox"
          verified
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );
    act(() => screen.getByRole("button", { name: "Show more" }).click());
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("offers the retry of a failed page only when a click would load it", () => {
    const onLoadMore = vi.fn();
    const recent = Array.from({ length: RECENTS_PREVIEW + 2 }, (_, index) =>
      session(50 - index, `2026-12-23T07:${String(50 - index).padStart(2, "0")}:00Z`),
    );
    render(
      <OverlayProvider>
        <SessionSidebarView
          collapsed={false}
          list={{ hasMore: true, pinned: [], recent }}
          loadingMore={false}
          loadMoreFailed
          onArchive={vi.fn()}
          onLoadMore={onLoadMore}
          onToggleCollapsed={vi.fn()}
          onTogglePin={vi.fn()}
          pathname="/w/acme/inbox"
          verified
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );
    // Loaded rows are hidden: this click only reveals them.
    act(() => screen.getByRole("button", { name: "Show more" }).click());
    expect(onLoadMore).not.toHaveBeenCalled();
    act(() => screen.getByRole("button", { name: /Try again/ }).click());
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("shows nothing without Supabase", async () => {
    const { container } = render(<SessionSidebarList workspace={{ id: "w", slug: "acme" }} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(container).toBeEmptyDOMElement();
  });

  it("says when there are no active sessions", async () => {
    await mount({ hasMore: false, pinned: [], recent: [] });
    expect(screen.getByText("No active sessions")).toBeInTheDocument();
  });
});
