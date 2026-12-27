import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isSessionDetailHoverPointer,
  isSessionDetailPrefetchResource,
  prefetchSessionDetailOnce,
  SessionDetailLink,
  shouldReuseSessionDetailPrefetch,
  type SessionDetailPrefetch,
} from "@/features/sessions/components/session-detail-link";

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

  it("does not treat a pointer of unknown type as hover intent", () => {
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
    vi.spyOn(performance, "now").mockReturnValue(1_000);
    const prefetches = new Map<string, SessionDetailPrefetch>();
    const prefetch = vi.fn<(href: string) => void>();
    const keyOf = (call: number) => new URL(prefetch.mock.calls[call]![0], "http://localhost");
    return { keyOf, prefetch, prefetches };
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
});
