import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isSessionDetailHoverPointer,
  isSessionDetailPrefetchFresh,
  isSessionDetailPrefetchResource,
  prefetchSessionDetailOnce,
  SessionDetailLink,
  shouldReuseSessionDetailPrefetch,
  type SessionDetailPrefetch,
} from "@/features/sessions/components/session-detail-link";
import { SESSION_PREFETCH_FRESH_MS } from "@/lib/performance/session-prefetch";

vi.mock("next/link", () => ({
  default: ({ prefetch, ...props }: ComponentProps<"a"> & { prefetch?: boolean }) =>
    createElement("a", { ...props, "data-prefetch": String(prefetch) }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn() }),
}));

describe("SessionDetailLink", () => {
  it("disables automatic Link prefetch while preserving native anchor navigation", () => {
    const html = renderToStaticMarkup(
      createElement(SessionDetailLink, { href: "/w/acme/sessions/7" }, "Open session"),
    );

    expect(html).toContain('href="/w/acme/sessions/7"');
    expect(html).toContain('data-prefetch="false"');
    expect(html).toContain("Open session");
  });

  it("recognizes hover-capable pointers without treating touch as hover intent", () => {
    expect(isSessionDetailHoverPointer("mouse")).toBe(true);
    expect(isSessionDetailHoverPointer("pen")).toBe(true);
    expect(isSessionDetailHoverPointer("touch")).toBe(false);
    expect(isSessionDetailHoverPointer("")).toBe(false);
  });
});

describe("session detail prefetch reuse", () => {
  it("matches only the RSC response for the opened session", () => {
    expect(
      isSessionDetailPrefetchResource(
        "http://localhost:3100/w/acme/sessions/7?_rsc=abc",
        "/w/acme/sessions/7",
      ),
    ).toBe(true);
    expect(
      isSessionDetailPrefetchResource(
        "http://localhost:3100/w/acme/sessions/8?_rsc=abc",
        "/w/acme/sessions/7",
      ),
    ).toBe(false);
    expect(
      isSessionDetailPrefetchResource(
        "http://localhost:3100/w/acme/sessions/7",
        "/w/acme/sessions/7",
      ),
    ).toBe(false);
  });

  it("matches only the response of the same prefetch", () => {
    const current = "/w/acme/sessions/7?prefetched=b";
    expect(
      isSessionDetailPrefetchResource(
        "http://localhost:3100/w/acme/sessions/7?prefetched=b&_rsc=abc",
        current,
      ),
    ).toBe(true);
    expect(
      isSessionDetailPrefetchResource(
        "http://localhost:3100/w/acme/sessions/7?prefetched=a&_rsc=abc",
        current,
      ),
    ).toBe(false);
    expect(
      isSessionDetailPrefetchResource("http://localhost:3100/w/acme/sessions/7?_rsc=abc", current),
    ).toBe(false);
  });

  it("reuses a prefetch only for an unmodified click that already started one", () => {
    expect(
      shouldReuseSessionDetailPrefetch({
        defaultPrevented: false,
        prefetchStarted: true,
        unmodifiedPrimaryClick: true,
      }),
    ).toBe(true);
    expect(
      shouldReuseSessionDetailPrefetch({
        defaultPrevented: false,
        prefetchStarted: false,
        unmodifiedPrimaryClick: true,
      }),
    ).toBe(false);
    expect(
      shouldReuseSessionDetailPrefetch({
        defaultPrevented: true,
        prefetchStarted: true,
        unmodifiedPrimaryClick: true,
      }),
    ).toBe(false);
    expect(
      shouldReuseSessionDetailPrefetch({
        defaultPrevented: false,
        prefetchStarted: true,
        unmodifiedPrimaryClick: false,
      }),
    ).toBe(false);
  });
});

describe("prefetchSessionDetailOnce", () => {
  afterEach(() => vi.restoreAllMocks());

  function setup() {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
    const prefetches = new Map<string, SessionDetailPrefetch>();
    const prefetch = vi.fn<(href: string) => void>();
    const keyOf = (call: number) => new URL(prefetch.mock.calls[call]![0], "http://localhost");
    return { clock, keyOf, prefetch, prefetches };
  }

  it("shares one keyed prefetch per session while it stays fresh", () => {
    const { keyOf, prefetch, prefetches } = setup();

    const first = prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/7", prefetch, "v1");
    const again = prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/7", prefetch, "v1");
    prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/8", prefetch, "v1");

    expect(again).toBe(first);
    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(keyOf(0).pathname).toBe("/w/acme/sessions/7");
    expect(keyOf(0).searchParams.get("prefetched")).toBe(first.key);
    expect(keyOf(1).pathname).toBe("/w/acme/sessions/8");
    expect(keyOf(1).searchParams.get("prefetched")).not.toBe(first.key);
  });

  it("keeps the link's own query and names the prefetch after it", () => {
    const { prefetch, prefetches } = setup();

    const { key } = prefetchSessionDetailOnce(
      prefetches,
      "/w/acme/sessions/7?returnTo=%2Fw%2Facme%2Fsessions",
      prefetch,
    );

    expect(prefetch).toHaveBeenCalledExactlyOnceWith(
      `/w/acme/sessions/7?returnTo=%2Fw%2Facme%2Fsessions&prefetched=${key}`,
    );
  });

  it("prefetches again under a new key once the session changes", () => {
    const { keyOf, prefetch, prefetches } = setup();

    const stale = prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/7", prefetch, "running");
    const current = prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/7", prefetch, "review");

    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(current.key).not.toBe(stale.key);
    expect(keyOf(1).searchParams.get("prefetched")).toBe(current.key);
    expect(prefetches.get("/w/acme/sessions/7")).toBe(current);
  });

  it("prefetches again once the last prefetch is no longer recent", () => {
    const { clock, prefetch, prefetches } = setup();

    const first = prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/7", prefetch, "v1");
    clock.mockReturnValue(1_000 + SESSION_PREFETCH_FRESH_MS);
    expect(prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/7", prefetch, "v1")).toBe(first);
    clock.mockReturnValue(1_001 + SESSION_PREFETCH_FRESH_MS);
    expect(prefetchSessionDetailOnce(prefetches, "/w/acme/sessions/7", prefetch, "v1")).not.toBe(
      first,
    );
    expect(prefetch).toHaveBeenCalledTimes(2);
  });

  it("treats a prefetch as fresh only for the same version within the window", () => {
    const prefetched = { key: "a", startedAt: 0, version: "v1" };

    expect(isSessionDetailPrefetchFresh(prefetched, "v1", SESSION_PREFETCH_FRESH_MS)).toBe(true);
    expect(isSessionDetailPrefetchFresh(prefetched, "v1", SESSION_PREFETCH_FRESH_MS + 1)).toBe(
      false,
    );
    expect(isSessionDetailPrefetchFresh(prefetched, "v2", 0)).toBe(false);
  });
});
