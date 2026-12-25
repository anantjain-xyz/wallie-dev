"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ButtonAnchor } from "@/components/ui/button";

type RouteProgressContextValue = {
  setNoticeHost?: (element: HTMLDivElement | null) => void;
  startNavigation: (href?: string) => void;
  /**
   * Ends the progress a link click started. Call it when a link's own `onClick` or
   * `onNavigate` holds the navigation: both run after the click has started the progress.
   */
  stopNavigation: () => void;
};

const RouteProgressContext = createContext<RouteProgressContextValue | null>(null);
const optionalRouteProgressContext: RouteProgressContextValue = {
  startNavigation: () => {},
  stopNavigation: () => {},
};
export const ROUTE_NAVIGATION_STARTED_EVENT = "wallie:route-navigation-started";

export function useRouteProgress() {
  const context = useContext(RouteProgressContext);

  if (!context) throw new Error("useRouteProgress must be used within RouteProgressProvider");

  return context;
}

/** Allows route-owning screens to render outside the root shell in unit tests. */
export function useOptionalRouteProgress() {
  return useContext(RouteProgressContext) ?? optionalRouteProgressContext;
}

export function RouteProgressNoticeSlot() {
  const { setNoticeHost } = useOptionalRouteProgress();
  return <div ref={setNoticeHost} />;
}

function routeKey(pathname: string, search: string) {
  return search ? `${pathname}?${search}` : pathname;
}

function destinationKey(href: string) {
  const destination = new URL(href, window.location.href);
  return routeKey(destination.pathname, destination.searchParams.toString());
}

function browserRouteKey() {
  return routeKey(window.location.pathname, window.location.search.slice(1));
}

export function shouldTrackRouteClick(
  event: MouseEvent | ReactMouseEvent,
  anchor: HTMLAnchorElement,
) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    anchor.hasAttribute("data-guarded-factory-link") ||
    anchor.hasAttribute("download") ||
    (anchor.target && anchor.target !== "_self")
  ) {
    return false;
  }

  const destination = new URL(anchor.href, window.location.href);
  if (destination.origin !== window.location.origin) return false;
  if (destination.protocol !== "http:" && destination.protocol !== "https:") return false;

  return destinationKey(destination.href) !== browserRouteKey();
}

/** Only route fallbacks block readiness; active runs and local actions stay usable. */
export function hasUsableRouteContent() {
  const main = document.getElementById("main-content");
  return Boolean(
    main && document.querySelector("h1") && !main.querySelector("[data-route-loading]"),
  );
}

export function RouteProgressProvider({ children }: { children: ReactNode }) {
  const startedAtRouteRef = useRef<string | null>(null);
  const activeRef = useRef(false);
  const initialHistoryStateRef = useRef<unknown>(null);
  const initialErrorRef = useRef<Element | null>(null);
  const frameRef = useRef<number | null>(null);
  const monitorFrameRef = useRef<number | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const [visible, setVisible] = useState(false);
  const [slow, setSlow] = useState(false);
  const [requestedHref, setRequestedHref] = useState<string | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const sourceFocus = useRef<HTMLElement | null>(null);
  const [noticeHost, setNoticeHost] = useState<HTMLDivElement | null>(null);

  const stopNavigation = useCallback(() => {
    activeRef.current = false;
    startedAtRouteRef.current = null;
    if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    if (monitorFrameRef.current !== null) window.cancelAnimationFrame(monitorFrameRef.current);
    if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    frameRef.current = null;
    monitorFrameRef.current = null;
    timeoutRef.current = null;
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
    showTimerRef.current = null;
    sourceFocus.current = null;
    setVisible(false);
    setSlow(false);
  }, []);

  const startNavigation = useCallback(
    (href?: string) => {
      window.dispatchEvent(new Event(ROUTE_NAVIGATION_STARTED_EVENT));
      if (href && destinationKey(href) === browserRouteKey()) {
        if (hasUsableRouteContent()) stopNavigation();
        return;
      }

      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      if (monitorFrameRef.current !== null) {
        window.cancelAnimationFrame(monitorFrameRef.current);
        monitorFrameRef.current = null;
      }
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);

      if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
      setSlow(false);
      setRequestedHref(href ?? null);
      activeRef.current = true;
      const focused = document.activeElement;
      sourceFocus.current =
        focused instanceof HTMLElement && focused !== document.body ? focused : null;
      initialErrorRef.current = document.querySelector("[data-route-error]");
      startedAtRouteRef.current = browserRouteKey();
      // App Router commits same-URL redirects with replaceState too. Observe the
      // committed history entry, without treating old usable content as completion.
      initialHistoryStateRef.current = window.history.state;
      setVisible(false);
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        if (!activeRef.current) return;
        if (
          (startedAtRouteRef.current !== browserRouteKey() ||
            initialHistoryStateRef.current !== window.history.state) &&
          hasUsableRouteContent()
        ) {
          stopNavigation();
          return;
        }

        const monitorRoute = () => {
          if (!activeRef.current) return;
          if (
            (document.querySelector("[data-route-error]") &&
              document.querySelector("[data-route-error]") !== initialErrorRef.current) ||
            ((startedAtRouteRef.current !== browserRouteKey() ||
              initialHistoryStateRef.current !== window.history.state) &&
              hasUsableRouteContent())
          ) {
            stopNavigation();
            return;
          }
          monitorFrameRef.current = window.requestAnimationFrame(monitorRoute);
        };
        monitorFrameRef.current = window.requestAnimationFrame(monitorRoute);
      });
      showTimerRef.current = window.setTimeout(() => {
        showTimerRef.current = null;
        if (activeRef.current) setVisible(true);
      }, 150);
      // A timeout is not proof of success. Keep waiting and offer an explicit recovery path.
      timeoutRef.current = window.setTimeout(() => {
        if (activeRef.current) setSlow(true);
      }, 15_000);
    },
    [stopNavigation],
  );

  useEffect(() => {
    function handleClick(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>("a[href]");
      if (!anchor || !shouldTrackRouteClick(event, anchor)) return;
      startNavigation(anchor.href);
    }

    // Page leave guards hold a link click from a capture listener on `document`, added after
    // this one. Listening on the body runs after all of them, so a held click starts nothing.
    // It must stay a capture listener: `Link` prevents the default of every click it routes.
    const { body } = document;
    body.addEventListener("click", handleClick, true);
    return () => {
      body.removeEventListener("click", handleClick, true);
      stopNavigation();
    };
  }, [startNavigation, stopNavigation]);

  const context = useMemo(
    () => ({ setNoticeHost, startNavigation, stopNavigation }),
    [startNavigation, stopNavigation],
  );
  const notice = slow ? (
    <div
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-(--panel-edge) px-2 py-1"
      data-route-notice=""
    >
      <p className="type-body font-semibold text-foreground" role="status">
        This page is taking longer than usual.
      </p>
      <div className="flex flex-wrap items-center gap-1">
        <ButtonAnchor
          className="ui-button min-h-11 sm:min-h-9"
          href={requestedHref ?? browserRouteKey()}
        >
          Open page again
        </ButtonAnchor>
        <button
          type="button"
          className="ui-link-action sm:min-h-9"
          onClick={(event) => {
            if (event.currentTarget === document.activeElement) {
              const source = sourceFocus.current;
              const target =
                source?.isConnected && source.getClientRects().length
                  ? source
                  : document.querySelector<HTMLElement>("#main-content");
              target?.focus({ preventScroll: true });
            }
            stopNavigation();
          }}
        >
          Dismiss
        </button>
      </div>
    </div>
  ) : null;

  return (
    <RouteProgressContext value={context}>
      {noticeHost ? createPortal(notice, noticeHost) : notice}
      {children}
      {visible ? (
        <div aria-live="polite" className="ui-route-progress" data-route-progress role="status">
          <span className="sr-only">Loading page…</span>
          <span aria-hidden="true" className="ui-route-progress-value" />
        </div>
      ) : null}
    </RouteProgressContext>
  );
}
