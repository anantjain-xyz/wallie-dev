// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { OVERLAY_ROOT_ID } from "@/components/ui/portal-root";
import type { RecoverySource } from "@/features/wallie/realtime-recovery";
import type {
  FactoryInbox,
  FactoryInboxItem,
  FactoryInboxKind,
} from "@/lib/factories/inbox-schema";
import { FactoryInboxPage, FactoryInboxUnavailable, groupInboxItems } from "./inbox-page";

const recovery = vi.hoisted(() => ({
  register: vi.fn<(source: RecoverySource) => () => void>(() => () => {}),
  invalidate: vi.fn(),
  retry: vi.fn(),
}));

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("@/features/wallie/realtime-recovery-context", () => ({
  useRealtimeRecovery: () => ({ recovery }),
}));

const reportPendingCounts = vi.hoisted(() => vi.fn());
vi.mock("@/features/factory-inbox/inbox-pending-context", () => ({
  useOptionalPendingInbox: () => ({ reportVerifiedCounts: reportPendingCounts }),
}));

const workspaceId = "11111111-1111-4111-8111-111111111111";
const factoryId = "22222222-2222-4222-8222-222222222222";
const stageId = "33333333-3333-4333-8333-333333333333";
const artifactId = "44444444-4444-4444-8444-444444444444";
const clarificationId = "55555555-5555-4555-8555-555555555555";
const happenedAt = "2026-11-19T08:00:00.000Z";
const empty = { items: [], counts: { review: 0, clarification: 0 }, nextCursor: null };
const review = {
  sessionId: "66666666-6666-4666-8666-666666666666",
  sessionNumber: 22,
  title: "Payment integration",
  factoryId,
  factoryName: "Payments",
  stageId,
  stageSlug: "verify",
  stageName: "Verify",
  artifactId,
  artifactVersion: 3,
  reviewRevision: 7,
  clarificationId: null,
  kind: "review",
  sourceLabel: "Release agent",
  occurredAt: happenedAt,
  hasBlockingFeedback: true,
} as const;

function renderInbox(
  inbox: FactoryInbox | null,
  initialNow = happenedAt,
  scope: { cursor?: string; kind?: FactoryInboxKind; allFactories?: boolean } = {},
) {
  return render(
    <FactoryInboxPage
      cursor={scope.cursor ?? null}
      factoryId={scope.allFactories ? null : factoryId}
      factoryScopeKey="current-factories"
      initialInbox={inbox}
      initialNow={initialNow}
      kind={scope.kind}
      memberId="88888888-8888-4888-8888-888888888888"
      workspaceId={workspaceId}
      workspaceSlug="acme"
    />,
  );
}

function recoverySource() {
  const source = recovery.register.mock.calls[0]?.[0];
  if (!source) throw new Error("Inbox did not register its recovery source.");
  return source;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("FactoryInboxPage", () => {
  it.each([false, true])(
    "links to the exact review and clarification (All: %s)",
    (allFactories) => {
      renderInbox(
        {
          items: [
            review,
            {
              ...review,
              title: "Confirm the rollout",
              sessionId: "77777777-7777-4777-8777-777777777777",
              sessionNumber: 23,
              kind: "clarification",
              clarificationId,
              hasBlockingFeedback: false,
            },
          ],
          counts: { review: 1, clarification: 1 },
          nextCursor: null,
        },
        happenedAt,
        { allFactories },
      );
      const returnTo = encodeURIComponent(
        `/w/acme/inbox?factory=${allFactories ? "all" : factoryId}`,
      );

      expect(screen.getByRole("link", { name: "All items 2" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.getByRole("link", { name: "Reviews 1" })).toBeVisible();
      expect(screen.getByRole("link", { name: "Clarifications 1" })).toBeVisible();
      expect(screen.getByText("Open blocking request")).toBeVisible();
      expect(screen.getAllByText("Payments · Verify · Version 3")).toHaveLength(2);
      expect(screen.getAllByText(/Release agent/)).toHaveLength(2);
      const reviewLink = screen.getByRole("link", { name: "Payment integration" });
      expect(reviewLink.closest("li")?.querySelectorAll("a")).toHaveLength(1);
      expect(reviewLink).toHaveAttribute(
        "href",
        `/w/acme/sessions/22?artifactStage=verify&artifactId=${artifactId}&artifactVersion=3&reviewStageId=${stageId}&reviewRevision=7&returnTo=${returnTo}`,
      );
      expect(reviewLink.className).not.toMatch(/\bunderline\b/);
      expect(reviewLink).toHaveClass("hover:text-accent");
      expect(reviewLink).toHaveClass("after:absolute", "after:inset-0");
      expect(screen.getByRole("link", { name: "Confirm the rollout" })).toHaveAttribute(
        "href",
        `/w/acme/sessions/23?artifactStage=verify&artifactId=${artifactId}&artifactVersion=3&reviewStageId=${stageId}&reviewRevision=7&clarificationId=${clarificationId}&returnTo=${returnTo}`,
      );
    },
  );

  it("reads the decision and blocker before the exact work link", () => {
    renderInbox({ items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null });
    const target = screen.getByRole("link", { name: "Payment integration" });
    const row = within(target.closest("li")!);
    for (const label of ["Awaiting review", "Open blocking request"]) {
      const status = row.getByText(label, { exact: true });
      expect(status).toBeVisible();
      expect(
        status.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Open blocking request" })).not.toBeInTheDocument();
  });

  it("groups the newest-first page by waiting time without reordering it", () => {
    const at = (
      iso: string,
      sessionNumber: number,
      extra: Partial<FactoryInboxItem> = {},
    ): FactoryInboxItem =>
      ({
        ...review,
        ...extra,
        sessionId: `66666666-6666-4666-8666-${String(sessionNumber).padStart(12, "0")}`,
        sessionNumber,
        occurredAt: iso,
      }) as FactoryInboxItem;
    const groups = groupInboxItems(
      [
        at("2026-11-19T07:00:00.000Z", 1),
        at("2026-11-18T08:00:01.000Z", 2, { hasBlockingFeedback: false }),
        at("2026-11-18T08:00:00.000Z", 3),
        at("2026-11-10T08:00:00.000Z", 4, { kind: "clarification", clarificationId }),
      ],
      happenedAt,
    );
    expect(groups.map(({ age, items }) => [age, items.map((item) => item.sessionNumber)])).toEqual([
      ["recent", [1, 2]],
      ["older", [3, 4]],
    ]);
    expect(groups.map(({ kind, allBlocking }) => [kind, allBlocking])).toEqual([
      ["review", false],
      [null, true],
    ]);
  });

  it("moves a status shared by the group into its header and offers one review action", () => {
    renderInbox(
      {
        items: [
          review,
          {
            ...review,
            title: "Retry webhooks",
            sessionId: "77777777-7777-4777-8777-777777777777",
            sessionNumber: 23,
            hasBlockingFeedback: false,
            occurredAt: "2026-11-17T08:00:00.000Z",
          },
          {
            ...review,
            title: "Confirm the rollout",
            sessionId: "99999999-9999-4999-8999-999999999999",
            sessionNumber: 24,
            kind: "clarification",
            clarificationId,
            occurredAt: "2026-11-16T08:00:00.000Z",
          },
        ],
        counts: { review: 2, clarification: 1 },
        nextCursor: null,
      },
      happenedAt,
    );
    const [recent, older] = screen
      .getAllByRole("listitem")
      .filter((item) => item.classList.contains("sm:hidden"));
    expect(recent).toHaveTextContent("Awaiting reviewOpen blocking requestlast 24 hours1");
    // Mixed kinds keep the status on each row; Answer vs Review says what is needed.
    expect(older).toHaveTextContent(/^Waiting over a day2$/);

    const row = (title: string) => screen.getByRole("link", { name: title }).closest("li")!;
    const first = row("Payment integration");
    expect(first.firstElementChild).toHaveClass("max-sm:sr-only");
    expect(first).toHaveTextContent("#22Verify · v3Version 3");
    expect(first).not.toHaveTextContent("Blocking ·");
    expect(within(first).getByText("Review")).toHaveAttribute("aria-hidden", "true");
    expect(first.querySelectorAll("a")).toHaveLength(1);
    expect(row("Retry webhooks")).not.toHaveTextContent("Blocking ·");
    expect(row("Confirm the rollout")).toHaveTextContent("Blocking ·#24");
    expect(within(row("Confirm the rollout")).getByText("Answer")).toBeInTheDocument();
  });

  it.each([false, true])(
    "names the factory on phone rows only across factories (All: %s)",
    (allFactories) => {
      renderInbox(
        { items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null },
        happenedAt,
        { allFactories },
      );
      const phoneMeta = screen
        .getByRole("link", { name: review.title })
        .closest("li")!
        .querySelector("p.sm\\:hidden");
      expect(phoneMeta).toHaveTextContent(/^#22Verify · v3Version 3· \S+ ago/);
      if (allFactories) expect(phoneMeta).toHaveTextContent(/ago· Payments$/);
      else expect(phoneMeta).not.toHaveTextContent("Payments");
    },
  );

  it("refreshes from the phone icon button in the page header", () => {
    renderInbox({ items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null });
    const icon = screen.getByRole("button", { name: "Refresh Inbox" });
    expect(icon).toHaveClass("sm:hidden");
    expect(icon.closest("header")).toContainElement(screen.getByRole("heading", { name: "Inbox" }));
    expect(screen.getByRole("button", { name: "Refresh" })).toHaveClass("max-sm:hidden");
    fireEvent.click(icon);
    expect(recovery.retry).toHaveBeenCalledOnce();
    expect(icon).toBeDisabled();
    expect(icon).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Refreshing Inbox…");
  });

  it.each([false, true])(
    "preserves an exact Inbox handoff and resets only the cursor when changing views (All: %s)",
    async (allFactories) => {
      const snapshot = {
        items: [review],
        counts: { review: 27, clarification: 1 },
        nextCursor: "next",
      };
      const fetchInbox = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(snapshot));
      renderInbox(snapshot, happenedAt, { allFactories, cursor: "current", kind: "review" });

      const inbox = `/w/acme/inbox?factory=${allFactories ? "all" : factoryId}`;
      const href = screen.getByRole("link", { name: review.title }).getAttribute("href")!;
      expect(new URL(href, "http://localhost").searchParams.get("returnTo")).toBe(
        `${inbox}&kind=review&cursor=current`,
      );
      expect(screen.getByRole("link", { name: "Reviews 27" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.getByRole("link", { name: "Clarifications 1" })).toHaveAttribute(
        "href",
        `${inbox}&kind=clarification`,
      );
      expect(screen.getByRole("link", { name: "All items 28" })).toHaveAttribute("href", inbox);
      expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute(
        "href",
        `${inbox}&kind=review&cursor=next`,
      );
      expect(screen.getByRole("link", { name: "Back to newest" })).toHaveAttribute(
        "href",
        `${inbox}&kind=review`,
      );
      const signal = new AbortController().signal;
      await act(() => recoverySource().refresh(signal));
      expect(fetchInbox).toHaveBeenCalledWith(
        `/api/factories/inbox?workspaceId=${workspaceId}${allFactories ? "" : `&factoryId=${factoryId}`}&kind=review&cursor=current`,
        { cache: "no-store", signal },
      );
    },
  );

  it("offers separate recovery for an empty factory, older page and all-factory queue", () => {
    const view = renderInbox(empty, happenedAt, { cursor: "older", kind: "clarification" });
    expect(screen.getByText("You’ve reached the end of the inbox")).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to newest" })).toBeVisible();
    expect(screen.getByRole("link", { name: "View Inbox across factories" })).toHaveAttribute(
      "href",
      "/w/acme/inbox?factory=all&kind=clarification",
    );
    view.unmount();
    renderInbox(empty, happenedAt, { allFactories: true });
    expect(screen.getByText("Inbox zero—nothing waiting on you")).toBeVisible();
    expect(screen.getByRole("link", { name: "View sessions" })).toHaveAttribute(
      "href",
      "/w/acme/sessions?factory=all",
    );
  });

  it("offers an in-Inbox exit from an unavailable initial selection", () => {
    render(<FactoryInboxUnavailable factorySelector={null} kind="review" workspaceSlug="acme" />);
    expect(screen.getByRole("status")).toHaveTextContent("This factory’s Inbox isn’t available.");
    expect(screen.getByRole("link", { name: "View Inbox across factories" })).toHaveAttribute(
      "href",
      "/w/acme/inbox?factory=all&kind=review",
    );
  });

  it("waits for a refreshed catalog before widening after a factory denial", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ code: "factory_unavailable" }, { status: 404 }),
    );
    const view = renderInbox(empty, happenedAt, { kind: "clarification" });
    const widen = () => screen.queryByRole("link", { name: "View Inbox across factories" });
    expect(widen()).toBeVisible();

    const source = recoverySource();
    await act(async () => {
      await expect(source.refresh(new AbortController().signal)).rejects.toThrow(
        "Inbox unavailable.",
      );
    });
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(screen.getByText("This factory’s Inbox isn’t available.")).toBeVisible();
    expect(widen()).toBeNull();

    view.rerender(
      <FactoryInboxUnavailable
        factorySelector={null}
        hasActiveFactories={false}
        kind="clarification"
        workspaceSlug="acme"
      />,
    );
    expect(screen.getByText(/No active factories are available to you/)).toBeVisible();
    expect(widen()).toBeNull();

    view.rerender(
      <FactoryInboxUnavailable
        factorySelector={null}
        hasActiveFactories
        kind="clarification"
        workspaceSlug="acme"
      />,
    );
    expect(widen()).toHaveAttribute("href", "/w/acme/inbox?factory=all&kind=clarification");
  });

  it("acknowledges only the manual read, keeps rows visible, and prevents duplicate refreshes", async () => {
    const snapshot = { items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null };
    const automatic = Promise.withResolvers<Response>();
    const manual = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch")
      .mockReturnValueOnce(automatic.promise)
      .mockReturnValueOnce(manual.promise);
    renderInbox(snapshot);
    const source = recoverySource();
    const signal = new AbortController().signal;

    let background!: Promise<void>;
    await act(async () => {
      background = source.refresh(signal);
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const button = screen.getByRole("button", { name: "Refreshing…" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Refreshing Inbox…");
    fireEvent.click(button);
    expect(recovery.retry).toHaveBeenCalledOnce();
    automatic.resolve(Response.json(snapshot));
    await act(() => background);
    expect(button).toBeDisabled();
    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();

    let requested!: Promise<void>;
    await act(async () => {
      requested = source.refresh(signal);
    });
    manual.resolve(Response.json(snapshot));
    await act(() => requested);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("Inbox is up to date.");
  });

  it("keeps manual refresh pending through a superseding access recheck", async () => {
    const snapshot = { items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null };
    const superseded = Promise.withResolvers<Response>();
    const replacement = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch")
      .mockReturnValueOnce(superseded.promise)
      .mockReturnValueOnce(replacement.promise);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    renderInbox(snapshot, "2020-01-01T00:00:00.000Z");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const source = recoverySource();
    const signal = new AbortController().signal;
    let first!: Promise<void>;
    await act(async () => {
      first = source.refresh(signal);
    });

    act(() => window.dispatchEvent(new Event("focus")));
    expect(screen.getByText("Checking Inbox access…")).toBeVisible();
    expect(screen.queryByRole("heading", { name: review.title })).not.toBeInTheDocument();
    superseded.resolve(Response.json(snapshot));
    await act(() => first);
    expect(screen.getByRole("button", { name: "Refreshing…" })).toBeDisabled();
    expect(screen.queryByText("Inbox is up to date.")).not.toBeInTheDocument();

    let second!: Promise<void>;
    await act(async () => {
      second = source.refresh(signal);
    });
    replacement.resolve(Response.json(snapshot));
    await act(() => second);
    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("Inbox is up to date.");
  });

  it("replaces rows and counts with fresh scoped reads and clears them if access is denied", async () => {
    const fetchInbox = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(empty))
      .mockResolvedValueOnce(
        Response.json({
          items: [review],
          counts: { review: 1, clarification: 0 },
          nextCursor: null,
        }),
      )
      .mockResolvedValueOnce(Response.json({}, { status: 404 }));
    renderInbox({ items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null });

    const source = recoverySource();
    const signal = new AbortController().signal;
    await act(() => source.refresh(signal));
    expect(fetchInbox).toHaveBeenCalledWith(
      `/api/factories/inbox?workspaceId=${workspaceId}&factoryId=${factoryId}`,
      { cache: "no-store", signal },
    );
    expect(screen.queryByRole("heading", { name: review.title })).toBeNull();
    expect(screen.getByText("All caught up in this factory")).toBeVisible();
    await act(() => source.refresh(signal));
    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();
    await act(async () => {
      await expect(source.refresh(signal)).rejects.toThrow("Inbox unavailable.");
    });
    expect(screen.queryByRole("heading", { name: review.title })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Inbox item type" })).toBeNull();
    expect(screen.getByText("Can’t show Inbox right now. Refresh to try again.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(recovery.retry).toHaveBeenCalledOnce();
  });

  it("keeps the reconnect snapshot when a superseded refresh fails late", async () => {
    const prior = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => prior.promise)
      .mockResolvedValueOnce(
        Response.json({
          items: [review],
          counts: { review: 1, clarification: 0 },
          nextCursor: null,
        }),
      );
    renderInbox(empty);
    const source = recoverySource();

    const starting = new AbortController();
    const first = source.refresh(starting.signal).catch(() => {});
    act(() => starting.abort());
    await act(() => source.refresh(new AbortController().signal));
    await act(async () => {
      prior.reject(new Error("The old request lost its connection."));
      await first;
    });
    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();
    expect(screen.getByRole("link", { name: "Reviews 1" })).toBeVisible();
  });

  it("hides rows and counts behind a checking state when the access check is stale", () => {
    renderInbox(
      { items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null },
      "2020-01-01T00:00:00.000Z",
    );

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(screen.getByText("Checking Inbox access…")).toBeVisible();
    expect(screen.queryByRole("heading", { name: review.title })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Inbox item type" })).toBeNull();
    expect(recovery.invalidate).toHaveBeenCalled();
  });

  it("shows the offline state and hides protected rows when the browser goes offline", () => {
    renderInbox({ items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null });

    act(() => {
      window.dispatchEvent(new Event("offline"));
    });

    expect(screen.getByText("You’re offline. Reconnect to refresh your Inbox.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
    expect(screen.queryByRole("heading", { name: review.title })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Inbox item type" })).toBeNull();
  });

  it("hides server-rendered rows when mounting while offline", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    renderInbox({ items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null });

    expect(screen.queryByRole("heading", { name: review.title })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Inbox item type" })).toBeNull();
    expect(screen.getByText("You’re offline. Reconnect to refresh your Inbox.")).toBeVisible();
  });

  it("reports offline on mount and keeps it through rechecks while the browser stays offline", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    renderInbox(null, "2020-01-01T00:00:00.000Z");

    expect(screen.getByText("You’re offline. Reconnect to refresh your Inbox.")).toBeVisible();
    expect(screen.queryByText("Checking Inbox access…")).toBeNull();
    expect(screen.queryByText("This factory’s Inbox isn’t available.")).toBeNull();
    expect(recovery.invalidate).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(screen.getByText("You’re offline. Reconnect to refresh your Inbox.")).toBeVisible();
    expect(screen.queryByText("Checking Inbox access…")).toBeNull();
    expect(recovery.invalidate).toHaveBeenCalledTimes(1);
  });

  it("restores rows when a refresh succeeds after coming back online", async () => {
    const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        items: [review],
        counts: { review: 1, clarification: 0 },
        nextCursor: null,
      }),
    );
    renderInbox(null);
    const source = recoverySource();
    expect(screen.getByText("You’re offline. Reconnect to refresh your Inbox.")).toBeVisible();

    onLine.mockReturnValue(true);
    await act(() => source.refresh(new AbortController().signal));

    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();
    expect(screen.queryByText("You’re offline. Reconnect to refresh your Inbox.")).toBeNull();
  });

  it.each([401, 403, 404])(
    "treats a %i response as unavailable without confirming the resource exists",
    async (status) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({}, { status }));
      renderInbox(null);
      const source = recoverySource();

      await act(async () => {
        await expect(source.refresh(new AbortController().signal)).rejects.toThrow(
          "Inbox unavailable.",
        );
      });
      expect(screen.getByText("Can’t show Inbox right now. Refresh to try again.")).toBeVisible();
      expect(screen.queryByRole("heading", { name: review.title })).toBeNull();
    },
  );

  it("reports a failed read distinctly from denied access and restores rows on success", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({}, { status: 500 }))
      .mockResolvedValueOnce(
        Response.json({
          items: [review],
          counts: { review: 1, clarification: 0 },
          nextCursor: null,
        }),
      );
    renderInbox(null);
    const source = recoverySource();

    await act(async () => {
      await expect(source.refresh(new AbortController().signal)).rejects.toThrow(
        "Inbox unavailable.",
      );
    });
    expect(screen.getByText("Couldn’t load Inbox. Refresh to try again.")).toBeVisible();
    expect(screen.queryByText("This factory’s Inbox isn’t available.")).toBeNull();

    await act(() => source.refresh(new AbortController().signal));
    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();
    expect(screen.getByRole("link", { name: "Reviews 1" })).toBeVisible();
  });

  it("keeps fresh rows visible while a refresh revalidates, then updates them", async () => {
    const pending = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => pending.promise);
    renderInbox({ items: [review], counts: { review: 1, clarification: 0 }, nextCursor: null });
    const source = recoverySource();

    let refresh!: Promise<void>;
    await act(async () => {
      refresh = source.refresh(new AbortController().signal);
    });
    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();
    expect(screen.getByRole("link", { name: "Reviews 1" })).toBeVisible();
    expect(screen.queryByText("Checking Inbox access…")).toBeNull();

    pending.resolve(Response.json(empty));
    await act(() => refresh);
    expect(screen.getByText("All caught up in this factory")).toBeVisible();
    expect(screen.queryByRole("heading", { name: review.title })).toBeNull();
  });

  it("moves a hidden view to checking while the first read is in flight", async () => {
    const pending = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => pending.promise);
    renderInbox(null);
    const source = recoverySource();

    expect(screen.getByText("Can’t show Inbox right now. Refresh to try again.")).toBeVisible();

    let refresh!: Promise<void>;
    await act(async () => {
      refresh = source.refresh(new AbortController().signal);
    });
    expect(screen.getByText("Checking Inbox access…")).toBeVisible();

    pending.resolve(
      Response.json({
        items: [review],
        counts: { review: 1, clarification: 0 },
        nextCursor: null,
      }),
    );
    await act(() => refresh);
    expect(screen.getByRole("heading", { name: review.title })).toBeVisible();
  });

  it.each([false, true])(
    "syncs verified all-factory counts into the shared pending inbox (All: %s)",
    async (allFactories) => {
      const snapshot = {
        items: [review],
        counts: { review: 2, clarification: 1 },
        nextCursor: null,
      };
      vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(snapshot));
      renderInbox(snapshot, happenedAt, { allFactories });

      await act(() => recoverySource().refresh(new AbortController().signal));

      if (allFactories) {
        expect(reportPendingCounts).toHaveBeenCalledWith({ review: 2, clarification: 1 });
      } else {
        expect(reportPendingCounts).not.toHaveBeenCalled();
      }
    },
  );

  describe("J/K row navigation", () => {
    const olderAt = "2026-11-17T08:00:00.000Z";
    const items: FactoryInboxItem[] = [
      review,
      {
        ...review,
        title: "Confirm the rollout",
        sessionId: "77777777-7777-4777-8777-777777777777",
        sessionNumber: 23,
        kind: "clarification",
        clarificationId,
        hasBlockingFeedback: false,
      },
      // An older item starts a second phone group header between rows.
      {
        ...review,
        title: "Old migration",
        sessionId: "99999999-9999-4999-8999-999999999999",
        sessionNumber: 9,
        hasBlockingFeedback: false,
        occurredAt: olderAt,
      },
    ];

    function renderWithShortcuts(inbox: FactoryInbox) {
      const root = document.createElement("div");
      root.id = OVERLAY_ROOT_ID;
      document.body.append(root);
      return render(
        <OverlayProvider>
          <WorkspaceShortcutsProvider>
            <FactoryInboxPage
              cursor={null}
              factoryId={null}
              factoryScopeKey="current-factories"
              initialInbox={inbox}
              initialNow={happenedAt}
              memberId="88888888-8888-4888-8888-888888888888"
              workspaceId={workspaceId}
              workspaceSlug="acme"
            />
          </WorkspaceShortcutsProvider>
        </OverlayProvider>,
      );
    }

    afterEach(() => {
      window.localStorage.clear();
      document.getElementById(OVERLAY_ROOT_ID)?.remove();
    });

    async function waitForRuntime() {
      await waitFor(() =>
        expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull(),
      );
    }

    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key });

    it("moves focus through item title links and skips group headers", async () => {
      renderWithShortcuts({
        items,
        counts: { review: 2, clarification: 1 },
        nextCursor: null,
      });
      await waitForRuntime();
      expect(screen.getAllByRole("listitem")).toHaveLength(5);

      press("j");
      expect(screen.getByRole("link", { name: "Payment integration" })).toHaveFocus();
      press("j");
      expect(screen.getByRole("link", { name: "Confirm the rollout" })).toHaveFocus();
      press("j");
      expect(screen.getByRole("link", { name: "Old migration" })).toHaveFocus();
      press("j");
      expect(screen.getByRole("link", { name: "Old migration" })).toHaveFocus();
      press("k");
      expect(screen.getByRole("link", { name: "Confirm the rollout" })).toHaveFocus();
      expect(screen.getByRole("link", { name: "Confirm the rollout" })).toHaveAttribute(
        "href",
        expect.stringContaining("returnTo="),
      );
    });

    it("lists Next item and Previous item only while items are shown", async () => {
      const view = renderWithShortcuts({
        items,
        counts: { review: 2, clarification: 1 },
        nextCursor: null,
      });
      await waitForRuntime();

      press("?");
      let dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
      expect(within(dialog).getByText("Next item")).toBeInTheDocument();
      expect(within(dialog).getByText("Previous item")).toBeInTheDocument();
      view.unmount();
      document.getElementById(OVERLAY_ROOT_ID)?.remove();

      renderWithShortcuts(empty);
      await waitForRuntime();
      press("j");
      expect(document.body).toHaveFocus();
      press("?");
      dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
      expect(within(dialog).queryByText("Next item")).not.toBeInTheDocument();
      expect(within(dialog).queryByText("Previous item")).not.toBeInTheDocument();
    });
  });
});
