"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";

import { isUnmodifiedPrimaryClick, startInteraction } from "@/lib/telemetry/interaction-rum";
import {
  SESSION_PREFETCH_FRESH_MS,
  SESSION_PREFETCH_PARAM,
  sessionPageDataResponseEnd,
  sessionPrefetchHref,
} from "@/lib/performance/session-prefetch";

type Prefetch = (href: string) => void;

/** One intent prefetch of a session page, addressed by its own key. */
export type SessionDetailPrefetch = {
  key: string;
  startedAt: number;
  /** What the link knew about the session when the prefetch started. */
  version: string | undefined;
};

type SessionDetailPrefetches = Map<string, SessionDetailPrefetch>;

const SessionDetailPrefetchContext = createContext<SessionDetailPrefetches | null>(null);
// `router.prefetch` returns nothing and has no completion callback, so navigation waits on resource
// timings. Marked page data ends the wait at once. A tree or unmarked response keeps a quiet wait:
// Next can pick its fulfilled partial head over the pending full one and issue a third RSC request.
// Do not wait for marked data alone: if it is missing or fails, every click waits for the deadline.
const PREFETCH_SETTLE_TIMEOUT_MS = 2_000;
const PREFETCH_QUIET_MS = 80;

export function isSessionDetailHoverPointer(pointerType: string) {
  return pointerType === "mouse" || pointerType === "pen";
}

export function isSessionDetailPrefetchResource(resourceUrl: string, href: string) {
  try {
    const resource = new URL(resourceUrl);
    const target = new URL(href, resource.origin);
    // An earlier prefetch of the same session must not settle this one.
    return (
      resource.pathname === target.pathname &&
      resource.searchParams.has("_rsc") &&
      resource.searchParams.get(SESSION_PREFETCH_PARAM) ===
        target.searchParams.get(SESSION_PREFETCH_PARAM)
    );
  } catch {
    return false;
  }
}

let prefetchSequence = 0;

function nextSessionDetailPrefetchKey() {
  prefetchSequence += 1;
  return `${Date.now().toString(36)}${prefetchSequence.toString(36)}`;
}

/** A prefetch is reused only while it is recent and the session has not changed since. */
function isSessionDetailPrefetchFresh(
  prefetched: SessionDetailPrefetch,
  version: string | undefined,
  now: number,
) {
  return prefetched.version === version && now - prefetched.startedAt <= SESSION_PREFETCH_FRESH_MS;
}

/**
 * Start a prefetch for the session unless a fresh one exists, and return the
 * one a click should open. A replaced prefetch gets a new key, so the router
 * requests the page again instead of reusing its cached copy.
 */
export function prefetchSessionDetailOnce(
  prefetches: SessionDetailPrefetches,
  href: string,
  prefetch: Prefetch,
  version?: string,
) {
  const now = performance.now();
  const current = prefetches.get(href);
  if (current && isSessionDetailPrefetchFresh(current, version, now)) return current;

  const next = { key: nextSessionDetailPrefetchKey(), startedAt: now, version };
  prefetches.set(href, next);
  prefetch(sessionPrefetchHref(href, next.key));
  return next;
}

export function shouldReuseSessionDetailPrefetch(input: {
  defaultPrevented: boolean;
  prefetchStarted: boolean;
  unmodifiedPrimaryClick: boolean;
}) {
  return input.prefetchStarted && input.unmodifiedPrimaryClick && !input.defaultPrevented;
}

function sessionDetailPrefetchHasBody(entry: PerformanceResourceTiming) {
  return entry.responseEnd > 0 && (entry.decodedBodySize > 0 || entry.transferSize > 0);
}

function waitForSessionDetailPrefetch(href: string, intentStartedAt: number, signal?: AbortSignal) {
  if (signal?.aborted || typeof PerformanceObserver === "undefined") return Promise.resolve();
  return new Promise<void>((resolve) => {
    let quietTimer = 0;
    let settled = false;
    let hasPageDataResponse = false;
    const timeout = window.setTimeout(finish, PREFETCH_SETTLE_TIMEOUT_MS);
    const observer = new PerformanceObserver((list) => {
      observeResponses(list.getEntries());
    });
    observer.observe({ type: "resource", buffered: true });
    signal?.addEventListener("abort", finish, { once: true });
    observeResponses(performance.getEntriesByType("resource"));

    function observeResponses(entries: PerformanceEntry[]) {
      for (const entry of entries) {
        if (
          !(entry instanceof PerformanceResourceTiming) ||
          !isSessionDetailPrefetchResource(entry.name, href) ||
          !sessionDetailPrefetchHasBody(entry)
        ) {
          continue;
        }
        const responseEnd = sessionPageDataResponseEnd(
          entry,
          href,
          intentStartedAt,
          location.origin,
        );
        if (responseEnd !== null) {
          hasPageDataResponse = true;
        }
        const delay = hasPageDataResponse ? 0 : PREFETCH_QUIET_MS;
        window.clearTimeout(quietTimer);
        quietTimer = window.setTimeout(finish, delay);
      }
    }

    function finish() {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      window.clearTimeout(quietTimer);
      observer.disconnect();
      signal?.removeEventListener("abort", finish);
      if (signal?.aborted) resolve();
      else requestAnimationFrame(() => resolve());
    }
  });
}

export function SessionDetailLinkPrefetchBoundary({ children }: { children: ReactNode }) {
  const [prefetches] = useState<SessionDetailPrefetches>(() => new Map());

  return (
    <SessionDetailPrefetchContext.Provider value={prefetches}>
      {children}
    </SessionDetailPrefetchContext.Provider>
  );
}

type SessionDetailLinkProps = Omit<
  ComponentProps<typeof Link>,
  "href" | "onFocus" | "onPointerDown" | "onPointerEnter" | "prefetch"
> & {
  href: string;
  onDeferredNavigation?: (
    wait: (signal: AbortSignal) => Promise<void>,
    navigate: () => void,
  ) => void;
  trackSessionsToDetail?: boolean;
  /**
   * Changes whenever the session shown by this link changes, such as its
   * updated time. A prefetch made for an earlier version is not reused.
   */
  version?: string;
};

export function SessionDetailLink({
  href,
  onClick,
  onDeferredNavigation,
  trackSessionsToDetail = false,
  version,
  ...props
}: SessionDetailLinkProps) {
  const router = useRouter();
  const boundaryPrefetches = useContext(SessionDetailPrefetchContext);
  const [localPrefetches] = useState<SessionDetailPrefetches>(() => new Map());
  const prefetches = boundaryPrefetches ?? localPrefetches;

  function prefetch() {
    return prefetchSessionDetailOnce(
      prefetches,
      href,
      (nextHref) => {
        router.prefetch(nextHref, { kind: PrefetchKind.FULL });
      },
      version,
    );
  }

  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onClick={(event) => {
        onClick?.(event);
        const unmodifiedPrimaryClick = isUnmodifiedPrimaryClick(event);
        if (!event.defaultPrevented && trackSessionsToDetail && unmodifiedPrimaryClick) {
          startInteraction(
            "sessions_to_detail",
            "/w/[workspaceSlug]/sessions",
            "/w/[workspaceSlug]/sessions/[sessionNumber]",
          );
        }
        if (
          !shouldReuseSessionDetailPrefetch({
            defaultPrevented: event.defaultPrevented,
            prefetchStarted: prefetches.has(href),
            unmodifiedPrimaryClick,
          })
        ) {
          return;
        }
        event.preventDefault();
        // Replaces a prefetch that is no longer fresh, then opens the current one.
        const { key, startedAt } = prefetch();
        const destination = sessionPrefetchHref(href, key);
        const navigate = () => router.push(destination);
        if (onDeferredNavigation) {
          onDeferredNavigation(
            (signal) => waitForSessionDetailPrefetch(destination, startedAt, signal),
            navigate,
          );
        } else {
          void waitForSessionDetailPrefetch(destination, startedAt).then(navigate);
        }
      }}
      onFocus={(event) => {
        if (!event.defaultPrevented) prefetch();
      }}
      onPointerDown={(event) => {
        if (!event.defaultPrevented && isSessionDetailHoverPointer(event.pointerType)) {
          prefetch();
        }
      }}
      onPointerEnter={(event) => {
        if (!event.defaultPrevented && isSessionDetailHoverPointer(event.pointerType)) {
          prefetch();
        }
      }}
    />
  );
}
