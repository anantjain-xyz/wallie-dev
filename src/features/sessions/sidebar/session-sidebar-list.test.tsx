// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionWriteResponseError } from "@/features/sessions/write-outcome";

import { SessionSidebarContext } from "./session-sidebar-context";
import {
  recentsCollapsedKey,
  SESSIONS_PREVIEW,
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
  // The rule of 9b1ae914 (#815): a label that names the action already says the state.
  it("names each pin button after what it does, without a pressed state that contradicts it", async () => {
    await mount(LIST);
    for (const { number, pinnedAt } of [...LIST.pinned, ...LIST.recent]) {
      const name = `${pinnedAt ? "Unpin" : "Pin"} session #${number}`;
      expect(screen.getByRole("button", { name })).not.toHaveAttribute("aria-pressed");
    }
  });

  it("shows the whole name of a focused session, which its row can cut off", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await mount(LIST);
    const link = screen.getByRole("link", { name: s2.title });
    while (document.activeElement !== link) await user.tab();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(s2.title);
  });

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

  it.each([
    ["is still running", "in_progress"],
    ["may be queued to run again", "rejected"],
  ] as const)("asks before archiving a session whose work %s", async (_, phaseStatus) => {
    await mount({ ...LIST, recent: [s2, s1, { ...s4, phaseStatus }] });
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

  const manyRecents = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      session(50 - index, `2026-12-23T07:${String(50 - index).padStart(2, "0")}:00Z`),
    );

  it("previews ten sessions, pins included; Show all reveals the rest and Show less hides them", async () => {
    await mount({ hasMore: false, pinned: [s3], recent: manyRecents(12) });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    expect(rowTitles("Pinned")).toHaveLength(1);
    expect(rowTitles("Recents")).toHaveLength(9);
    await user.click(screen.getByRole("button", { name: "Show all" }));
    expect(rowTitles("Recents")).toHaveLength(12);
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show less" }));
    expect(rowTitles("Recents")).toHaveLength(9);
  });

  it("offers no Show all when every session fits the preview", async () => {
    await mount({ hasMore: false, pinned: [s3], recent: manyRecents(SESSIONS_PREVIEW - 1) });
    expect(rowTitles("Recents")).toHaveLength(9);
    expect(screen.queryByRole("button", { name: /^Show/ })).toBeNull();
  });

  it("offers to try again when the rest could not load, beside the rows it has", () => {
    const onShowAll = vi.fn();
    const props = {
      collapsed: false,
      list: { hasMore: true, pinned: [], recent: manyRecents(12) },
      loadingMore: false,
      loadMoreFailed: true,
      onArchive: vi.fn(),
      onShowAll,
      onToggleCollapsed: vi.fn(),
      onTogglePin: vi.fn(),
      pathname: "/w/acme/inbox",
      showAll: true,
      verified: true,
      workspaceSlug: "acme",
    };
    const { rerender } = render(<SessionSidebarView {...props} />, { wrapper: OverlayProvider });
    expect(rowTitles("Recents")).toHaveLength(12);
    act(() => screen.getByRole("button", { name: /Try again/ }).click());
    expect(onShowAll).toHaveBeenLastCalledWith(true);
    rerender(<SessionSidebarView {...props} loadMoreFailed={false} loadingMore />);
    expect(screen.getByRole("button", { name: "Loading…" })).toBeDisabled();
    act(() => screen.getByRole("button", { name: "Show less" }).click());
    expect(onShowAll).toHaveBeenLastCalledWith(false);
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
