import { describe, expect, it } from "vitest";

import {
  SESSION_PAGE_DATA_SERVER_TIMING,
  sessionPageDataResponseEnd,
  sessionPrefetchHref,
  withoutSessionPrefetchParam,
} from "./session-prefetch";

const origin = "http://localhost:3100";
const href = "/w/acme/sessions/7";

describe("completed session page-data evidence", () => {
  const resource = {
    decodedBodySize: 500,
    name: `${origin}${href}?_rsc=page`,
    responseEnd: 120,
    responseStatus: 200,
    serverTiming: [{ name: SESSION_PAGE_DATA_SERVER_TIMING }],
    startTime: 100,
    transferSize: 700,
  };

  it("uses only the successful marked body from the current intent and destination", () => {
    expect(sessionPageDataResponseEnd(resource, href, 90, origin)).toBe(120);
    expect(sessionPageDataResponseEnd(resource, "/w/acme/sessions/8", 90, origin)).toBeNull();
    expect(sessionPageDataResponseEnd(resource, href, 110, origin)).toBeNull();
    expect(
      sessionPageDataResponseEnd(
        { ...resource, name: `https://other.example${href}?_rsc=page` },
        href,
        90,
        origin,
      ),
    ).toBeNull();
  });

  it("keeps the fallback guard for unmarked, incomplete, failed, or unsupported entries", () => {
    const incomplete = [
      { ...resource, serverTiming: [] },
      { ...resource, serverTiming: undefined },
      { ...resource, responseStatus: undefined },
      { ...resource, responseStatus: 500 },
      { ...resource, responseEnd: 0 },
      { ...resource, decodedBodySize: 0, transferSize: 0 },
      { ...resource, name: `${origin}${href}` },
    ];
    for (const entry of incomplete) {
      expect(sessionPageDataResponseEnd(entry, href, 90, origin)).toBeNull();
    }
  });
});

describe("session prefetch addresses", () => {
  it("names a prefetch without disturbing the link's query or fragment", () => {
    expect(sessionPrefetchHref(href, "k1")).toBe(`${href}?prefetched=k1`);
    expect(sessionPrefetchHref(`${href}?returnTo=%2Fw%2Facme`, "k1")).toBe(
      `${href}?returnTo=%2Fw%2Facme&prefetched=k1`,
    );
    expect(sessionPrefetchHref(`${href}#runs`, "k1")).toBe(`${href}?prefetched=k1#runs`);
  });

  it("recovers the plain address once the session page has opened", () => {
    expect(withoutSessionPrefetchParam(`${origin}${href}?prefetched=k1`, origin)).toBe(href);
    expect(
      withoutSessionPrefetchParam(
        `${origin}${href}?returnTo=%2Fw%2Facme&prefetched=k1#runs`,
        origin,
      ),
    ).toBe(`${href}?returnTo=%2Fw%2Facme#runs`);
    expect(withoutSessionPrefetchParam(`${origin}${href}?artifactStage=plan`, origin)).toBeNull();
  });

  it("still recognises the page data of a named prefetch", () => {
    const resource = {
      decodedBodySize: 500,
      name: `${origin}${href}?prefetched=k1&_rsc=page`,
      responseEnd: 120,
      responseStatus: 200,
      serverTiming: [{ name: SESSION_PAGE_DATA_SERVER_TIMING }],
      startTime: 100,
      transferSize: 700,
    };
    expect(sessionPageDataResponseEnd(resource, sessionPrefetchHref(href, "k1"), 90, origin)).toBe(
      120,
    );
  });
});
