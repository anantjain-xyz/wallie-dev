// @vitest-environment jsdom
import { useEffect, type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PipelineCard } from "@/features/pipeline/pipeline-page-client";
import { SessionLedgerRow } from "@/features/sessions/list/session-ledger-row";
import type { SessionListItem } from "@/features/sessions/types";

import { SessionDetailLink, SessionDetailLinkPrefetchBoundary } from "./session-detail-link";

const router = vi.hoisted(() => ({
  prefetch: vi.fn<(href: string) => void>(),
  push: vi.fn<(href: string) => void>(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
/** Next prefetches a visible link by itself unless the link opts out. */
vi.mock("next/link", () => ({
  default: function ViewportLink({
    href,
    prefetch,
    ...props
  }: ComponentProps<"a"> & { href: string; prefetch?: boolean | null }) {
    useEffect(() => {
      if (prefetch !== false) router.prefetch(href);
    }, [href, prefetch]);
    return <a {...props} href={href} />;
  },
}));

let now = 0;
beforeEach(() => {
  vi.stubGlobal("PerformanceObserver", undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      disconnect() {}
      observe() {}
      unobserve() {}
    },
  );
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function reset() {
  cleanup();
  now = 0;
  router.prefetch.mockReset();
  router.push.mockReset();
}

function session(number: number): SessionListItem {
  return {
    archivedAt: null,
    createdAt: "2026-09-07T10:00:00Z",
    currentArtifactVersion: 1,
    currentStageId: "plan",
    currentStageName: "Plan",
    currentStagePosition: 1,
    currentStageSlug: "plan",
    id: `session-${number}`,
    latestRunStatus: null,
    linearIssueId: null,
    linearIssueUrl: null,
    number,
    phaseStatus: "in_progress",
    pipelineId: "pipeline",
    pullRequestCount: 0,
    pullRequests: [],
    rejectionCount: 0,
    repositoryFullName: null,
    title: `Session ${number}`,
    updatedAt: "2026-09-07T10:00:00Z",
    workspaceId: "workspace",
  };
}
const hrefOf = (number: number) => `/w/acme/sessions/${number}`;

const surfaces: Record<string, (item: SessionListItem) => ReactNode> = {
  board: (item) => (
    <PipelineCard
      {...item}
      initialNow={item.updatedAt}
      key={item.id}
      pullRequestsJson="[]"
      workspaceSlug="acme"
    />
  ),
  link: (item) => (
    <SessionDetailLink href={hrefOf(item.number)} key={item.id}>
      {item.title}
    </SessionDetailLink>
  ),
  list: (item) => (
    <SessionLedgerRow
      initialNow={item.updatedAt}
      key={item.id}
      scope="all"
      session={item}
      workspaceSlug="acme"
    />
  ),
};

const gestures = {
  focus: (link: Element) => fireEvent.focus(link),
  mouse: (link: Element) => fireEvent.pointerEnter(link, { pointerType: "mouse" }),
  pen: (link: Element) => fireEvent.pointerEnter(link, { pointerType: "pen" }),
  touch: (link: Element) => fireEvent.pointerEnter(link, { pointerType: "touch" }),
};
type Gesture = keyof typeof gestures;

describe("session detail prefetching", () => {
  // Fix: 0eaf88fc (#240)
  it("requests one detail page per session the reader hovers or focuses within 15 seconds on the Board, on the List and in a bare link, and none for the rest", () => {
    const steps = fc.array(
      fc.record({
        elapsed: fc.nat({ max: 15_000 }),
        gesture: fc.constantFrom<Gesture>("focus", "mouse", "pen", "touch"),
        target: fc.nat(),
      }),
      { maxLength: 8 },
    );
    fc.assert(
      fc.property(fc.integer({ max: 5, min: 1 }), steps, (count, events) => {
        for (const [name, surface] of Object.entries(surfaces)) {
          reset();
          const sessions = Array.from({ length: count }, (_, index) => session(index + 1));
          const { container } = render(
            <OverlayProvider>
              <SessionDetailLinkPrefetchBoundary>
                {sessions.map(surface)}
              </SessionDetailLinkPrefetchBoundary>
            </OverlayProvider>,
          );
          const intended = new Set<string>();
          for (const { elapsed, gesture, target } of events) {
            now = Math.max(now, elapsed);
            const href = hrefOf((target % count) + 1);
            const link = container.querySelector(`a[href="${href}"]`);
            if (!link) throw new Error(`${name} has no link to ${href}`);
            act(() => void gestures[gesture](link));
            if (gesture !== "touch") intended.add(href);
          }
          const requested = router.prefetch.mock.calls.map(([href]) => href.split("?")[0]);
          expect(requested.sort(), name).toEqual([...intended].sort());
        }
      }),
      { numRuns: 15 },
    );
  });

  // Fix: 7580ee7b (#1099)
  it("opens a prefetched page only when it was requested at most 15 seconds ago for the session's current version", async () => {
    const routerCacheMs = 5 * 60_000;
    const step = fc.oneof(
      fc.constantFrom("hover", "focus", "click", "change"),
      fc.constantFrom(0, 1, 5_000, 14_999, 15_000, 15_001, 60_000, 299_000, 301_000),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { maxLength: 12 }),
        fc.integer({ max: 299_000, min: 15_001 }),
        fc.boolean(),
        async (steps, pause, versioned) => {
          reset();
          let version = 0;
          // The router keeps a prefetched address for minutes and ignores repeats meanwhile.
          const cache = new Map<string, { at: number; version: number }>();
          router.prefetch.mockImplementation((href) => {
            const cached = cache.get(href);
            if (!cached || now - cached.at > routerCacheMs) cache.set(href, { at: now, version });
          });
          const link = () => (
            <SessionDetailLink href={hrefOf(7)} version={versioned ? `v${version}` : undefined}>
              Open
            </SessionDetailLink>
          );
          const view = render(link());
          const anchor = view.getByRole("link", { name: "Open" });
          let intent = false;
          for (const action of [...steps, "hover", pause, "click", "change", "click"]) {
            if (typeof action === "number") now += action;
            else if (action === "change") {
              if (versioned) version += 1;
              view.rerender(link());
            } else if (action !== "click") {
              gestures[action === "hover" ? "mouse" : "focus"](anchor);
              intent = true;
            } else if (intent) {
              router.push.mockClear();
              await act(async () => void fireEvent.click(anchor));
              expect(router.push).toHaveBeenCalledOnce();
              const opened = router.push.mock.calls[0][0];
              expect(opened.split("?")[0]).toBe(hrefOf(7));
              const page = cache.get(opened);
              if (page) {
                expect(now - page.at).toBeLessThanOrEqual(15_000);
                expect(page.version).toBe(version);
              }
            }
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
