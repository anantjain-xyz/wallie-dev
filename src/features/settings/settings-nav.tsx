"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { Button } from "@/components/ui/button";
import { openSettingsDisclosure } from "@/features/settings/settings-disclosure";
import { useSettingsOutline } from "@/features/settings/settings-outline";
import {
  legacySettingsQueryHome,
  settingsForwardHref,
} from "@/features/settings/settings-section-homes";
import { cn } from "@/lib/utils";

type SettingsNavProps = {
  canManage: boolean;
  defaultFactoryId?: string;
  isOwner?: boolean;
  workspaceSlug: string;
};

/** The Settings sections, in page order. Settings holds only the viewer's own settings. */
export const SETTINGS_SECTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "profile", label: "Profile" },
  { id: "provider-access", label: "Provider access" },
  { id: "archived-bots", label: "Archived bots" },
  { id: "slack-account", label: "Slack account" },
  { id: "connected-clients", label: "My connected apps" },
  { id: "leave-workspace", label: "Leave workspace" },
];

/**
 * Scroll-spy choice: the first section, in outline order, that is inside the reading band.
 * `null` when none is, so the caller keeps the current highlight between sections.
 */
export function pickActiveSettingsSection(
  order: readonly string[],
  isInView: (id: string) => boolean,
) {
  return order.find(isInView) ?? null;
}

const SCROLL_KEYS = new Set([" ", "ArrowDown", "ArrowUp", "End", "Home", "PageDown", "PageUp"]);

function isEditable(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(?:INPUT|SELECT|TEXTAREA)$/u.test(target.tagName))
  );
}

/**
 * The Settings outline rail. It also forwards old Settings links: a `#hash` or `?category=` for
 * a section that moved to the Workspace area or under Factory replaces the URL with the
 * section's new home (`settings-section-homes.ts`), which the server cannot do for the hash.
 */
export function SettingsNav({
  canManage,
  defaultFactoryId,
  isOwner = false,
  workspaceSlug,
}: SettingsNavProps) {
  const router = useRouter();
  const search = useSearchParams().toString();
  const [activeAnchor, setActiveAnchor] = useState<string | null>(null);
  // A sub-nav click or deep link keeps its target highlighted until the reader scrolls.
  const pinnedAnchor = useRef<string | null>(null);
  const outlineContext = useSettingsOutline();
  const [jumpOpen, setJumpOpen] = useState(false);
  const jumpId = useId();
  const jumpButton = useRef<HTMLButtonElement>(null);
  // Rendered from the section registry, not from which sections have streamed in, so the
  // outline is complete on the first paint and does not grow as the page loads.
  const outline = outlineContext?.items ?? SETTINGS_SECTIONS;
  const reachTarget = useCallback((target: HTMLElement) => {
    openSettingsDisclosure(target);
    const heading = target.querySelector<HTMLElement>("[data-settings-heading]");
    heading?.focus({ preventScroll: true });
    pinnedAnchor.current = target.id;
    setActiveAnchor(target.id);
    setJumpOpen(false);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (target.isConnected) target.scrollIntoView({ block: "start" });
      });
    });
  }, []);

  useEffect(() => {
    const order = SETTINGS_SECTIONS.map(({ id }) => id);
    const sections = document.getElementById("settings-sections") ?? document.body;
    let pending: { id: string; origin: Element | null } | null = null;
    // Every observed section currently inside the reading band. The observer reports only
    // the sections that crossed it, so the full set is kept here.
    const inView = new Set<Element>();

    function syncActiveFromScroll() {
      if (pinnedAnchor.current) return;
      const next = pickActiveSettingsSection(order, (id) => {
        const section = document.getElementById(id);
        return Boolean(section && inView.has(section));
      });
      if (next) setActiveAnchor(next);
    }

    function releasePin(event: Event) {
      if (!pinnedAnchor.current) return;
      if (
        event instanceof KeyboardEvent &&
        (!SCROLL_KEYS.has(event.key) || isEditable(event.target))
      ) {
        return;
      }
      pinnedAnchor.current = null;
      syncActiveFromScroll();
    }

    function reachPendingHash() {
      if (!pending) return;
      const target = document.getElementById(pending.id);
      if (!target || target.closest("[hidden]")) return;
      const { origin } = pending;
      pending = null;
      if (document.activeElement === origin || document.activeElement === document.body) {
        reachTarget(target);
      }
    }

    function syncActiveHash() {
      const hash = window.location.hash;
      pending = null;
      const query = new URLSearchParams(search);
      const forward = settingsForwardHref({
        context: { canManage, defaultFactoryId, isOwner, query, workspaceSlug },
        hash,
        legacyHref: legacySettingsQueryHome(workspaceSlug, query),
        search,
      });
      if (forward) {
        router.replace(forward);
        return;
      }
      const anchor = hash.replace(/^#/u, "");
      if (!order.includes(anchor)) {
        pinnedAnchor.current = null;
        setActiveAnchor(null);
        syncActiveFromScroll();
        return;
      }
      pinnedAnchor.current = anchor;
      setActiveAnchor(anchor);
      pending = { id: anchor, origin: document.activeElement };
      reachPendingHash();
    }

    const observer =
      "IntersectionObserver" in window
        ? new IntersectionObserver(
            (entries) => {
              for (const { isIntersecting, target } of entries) {
                if (isIntersecting) inView.add(target);
                else inView.delete(target);
              }
              syncActiveFromScroll();
            },
            { rootMargin: "-80px 0px -60% 0px", threshold: [0, 1] },
          )
        : null;
    const observedSections = new WeakSet<HTMLElement>();

    syncActiveHash();
    window.addEventListener("hashchange", syncActiveHash);
    // Only reader-driven scrolling releases a pinned highlight; the programmatic scroll to a
    // clicked or linked section does not fire these.
    const releaseOptions = { capture: true, passive: true } as const;
    window.addEventListener("wheel", releasePin, releaseOptions);
    window.addEventListener("touchmove", releasePin, releaseOptions);
    window.addEventListener("pointerdown", releasePin, releaseOptions);
    window.addEventListener("keydown", releasePin, releaseOptions);

    // Sections stream in behind Suspense, so observe each one as it mounts. This only feeds
    // scroll-spy and pending deep links; the outline itself does not depend on it.
    function observeMountedSections() {
      let pruned = false;
      for (const section of inView) {
        if (!section.isConnected || section.closest("[hidden]")) {
          inView.delete(section);
          pruned = true;
        }
      }
      for (const id of order) {
        const section = document.getElementById(id);
        if (!section || !sections.contains(section) || observedSections.has(section)) continue;
        observedSections.add(section);
        observer?.observe(section);
      }
      if (pruned) syncActiveFromScroll();
      reachPendingHash();
    }

    observeMountedSections();
    const mutationObserver = new MutationObserver(observeMountedSections);
    mutationObserver.observe(sections, {
      attributes: true,
      attributeFilter: ["hidden"],
      childList: true,
      subtree: true,
    });

    return () => {
      mutationObserver.disconnect();
      observer?.disconnect();
      window.removeEventListener("hashchange", syncActiveHash);
      window.removeEventListener("wheel", releasePin, releaseOptions);
      window.removeEventListener("touchmove", releasePin, releaseOptions);
      window.removeEventListener("pointerdown", releasePin, releaseOptions);
      window.removeEventListener("keydown", releasePin, releaseOptions);
    };
  }, [canManage, defaultFactoryId, isOwner, reachTarget, router, search, workspaceSlug]);

  if (!outline.length) return null;
  return (
    <nav
      aria-label="Settings sections"
      className="row-start-2 mb-3 min-w-0 self-start sm:mb-6 lg:sticky lg:top-[calc(var(--shell-scroll-padding)+16px)] lg:col-start-1 lg:mb-0 lg:max-h-[calc(100dvh-var(--shell-scroll-padding)-24px)] lg:overflow-y-auto lg:border-e lg:border-border lg:pe-3 lg:pb-3"
      onKeyDown={(event) => {
        const button = jumpButton.current;
        if (event.key !== "Escape" || !jumpOpen || !button?.getClientRects().length) return;
        event.preventDefault();
        event.stopPropagation();
        setJumpOpen(false);
        button.focus();
      }}
    >
      <Button
        aria-controls={jumpId}
        aria-expanded={jumpOpen}
        className="ui-button min-h-11 w-full justify-between touch-manipulation lg:hidden"
        onClick={() => setJumpOpen((open) => !open)}
        ref={jumpButton}
        type="button"
      >
        Jump to a section
        <ChevronDownIcon aria-hidden="true" className={jumpOpen ? "rotate-180" : undefined} />
      </Button>
      <ul className={cn("space-y-0.5", jumpOpen ? "mt-1 lg:mt-0" : "hidden lg:block")} id={jumpId}>
        {outline.map((item) => (
          <li key={item.id}>
            <a
              aria-current={item.id === activeAnchor ? "location" : undefined}
              className={cn(
                "ui-factory-nav-link flex min-h-11 w-full whitespace-normal [overflow-wrap:anywhere] lg:min-h-8",
                // Hover only tints the row; the current section also gets a
                // foreground marker so the two never look alike.
                item.id === activeAnchor &&
                  "font-semibold text-foreground before:absolute before:inset-y-2 before:start-1 before:w-0.5 before:rounded-full before:bg-foreground",
              )}
              href={`#${item.id}`}
              onClick={(event) => {
                if (
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey &&
                  window.location.hash === event.currentTarget.hash
                ) {
                  const target = document.getElementById(item.id);
                  if (target) {
                    event.preventDefault();
                    reachTarget(target);
                  }
                }
              }}
            >
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
