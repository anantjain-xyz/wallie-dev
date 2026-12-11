"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { useRegisterShortcuts } from "@/components/app-shell/workspace-shortcuts-context";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";
import { useFactoryManagementLeaveGuard } from "@/features/settings/islands/factory-management-navigation";
import {
  FACTORY_ROW_ANCHOR_PREFIX,
  SETTINGS_CATEGORY_LINKS,
  type SettingsCategory,
} from "@/features/settings/settings-categories";
import { usePersonalSettingsGuard } from "@/features/settings/personal-settings-navigation";
import { openSettingsDisclosure } from "@/features/settings/settings-disclosure";
import { registerSettingsLeaveGuard } from "@/features/settings/settings-leave-guard";
import { useSettingsOutline } from "@/features/settings/settings-outline";
import { cn } from "@/lib/utils";

type SettingsCategoryNavProps = {
  activeCategory: SettingsCategory;
  canManage: boolean;
  workspaceSlug: string;
};

type SettingsHashRoute = {
  anchor: string;
  category: SettingsCategory;
};

const HASH_ROUTES: Record<string, SettingsHashRoute> = {
  "cloud-execution": { anchor: "verify", category: "integrations" },
  "connected-clients": { anchor: "connected-clients", category: "personal" },
  "connector-resources": { anchor: "connector-resources", category: "integrations" },
  "delivery-policy": { anchor: "delivery-policy", category: "integrations" },
  "coding-agent": { anchor: "runtime", category: "integrations" },
  "danger-zone": { anchor: "danger-zone", category: "workspace" },
  factories: { anchor: "factories", category: "workspace" },
  "factory-configuration": { anchor: "factory-configuration", category: "integrations" },
  "factory-management": { anchor: "factory-management", category: "workspace" },
  "factory-setup": { anchor: "factory-setup", category: "workspace" },
  github: { anchor: "github", category: "integrations" },
  linear: { anchor: "linear", category: "integrations" },
  "linear-routing": { anchor: "linear", category: "integrations" },
  maintenance: { anchor: "maintenance", category: "advanced" },
  members: { anchor: "members", category: "workspace" },
  "oauth-clients": { anchor: "oauth-clients", category: "workspace" },
  pipeline: { anchor: "pipeline", category: "integrations" },
  profile: { anchor: "profile", category: "personal" },
  "provider-access": { anchor: "provider-access", category: "personal" },
  repository: { anchor: "repository", category: "integrations" },
  "run-history": { anchor: "run-history", category: "advanced" },
  runtime: { anchor: "runtime", category: "integrations" },
  sandbox: { anchor: "sandbox", category: "integrations" },
  secrets: { anchor: "workspace-secrets", category: "integrations" },
  usage: { anchor: "usage", category: "advanced" },
  vercel: { anchor: "sandbox", category: "integrations" },
  verify: { anchor: "verify", category: "integrations" },
  workspace: { anchor: "workspace", category: "workspace" },
  "workspace-oauth-connections": { anchor: "workspace-oauth-connections", category: "workspace" },
  "workspace-secrets": { anchor: "workspace-secrets", category: "integrations" },
};

const SETTINGS_CATEGORY_SUBMENUS: Record<
  SettingsCategory,
  ReadonlyArray<{ id: string; label: string }>
> = {
  integrations: [
    { id: "github", label: "GitHub" },
    { id: "repository", label: "Repositories" },
    { id: "linear", label: "Linear" },
    { id: "sandbox", label: "Sandbox connections" },
    { id: "workspace-secrets", label: "Workspace secrets" },
    { id: "connector-resources", label: "Factory connectors" },
    { id: "factory-configuration", label: "Default factory" },
    { id: "pipeline", label: "Pipeline" },
    { id: "delivery-policy", label: "Delivery policy" },
    { id: "runtime", label: "Agent runtime" },
    { id: "verify", label: "Verify setup" },
  ],
  workspace: [
    { id: "workspace", label: "General" },
    { id: "factories", label: "Factories" },
    { id: "members", label: "Members" },
    { id: "oauth-clients", label: "OAuth clients" },
    { id: "workspace-oauth-connections", label: "App connections" },
    { id: "danger-zone", label: "Danger zone" },
  ],
  advanced: [
    { id: "usage", label: "Usage" },
    { id: "run-history", label: "Retention and exports" },
    { id: "maintenance", label: "Maintenance" },
  ],
  personal: [
    { id: "profile", label: "Profile" },
    { id: "provider-access", label: "Provider access" },
    { id: "connected-clients", label: "App connections" },
  ],
};

function isFactoryRowAnchor(anchor: string) {
  return (
    anchor.startsWith(FACTORY_ROW_ANCHOR_PREFIX) &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
      anchor.slice(FACTORY_ROW_ANCHOR_PREFIX.length),
    )
  );
}

export function resolveSettingsHashRoute(hash: string): SettingsHashRoute | null {
  const anchorId = hash.replace(/^#/u, "");
  if (isFactoryRowAnchor(anchorId)) return { anchor: anchorId, category: "workspace" };
  return Object.hasOwn(HASH_ROUTES, anchorId) ? HASH_ROUTES[anchorId] : null;
}

export function preloadSettingsCategory(category: SettingsCategory) {
  switch (category) {
    case "integrations":
      void import("@/features/settings/islands/integration-islands");
      break;
    case "advanced":
      void import("@/features/settings/islands/advanced-islands");
      break;
    case "workspace":
    case "personal":
      void import("@/features/settings/islands/workspace-islands");
      break;
  }
}

const managerAnchors = new Set([
  "run-history",
  "maintenance",
  "oauth-clients",
  "workspace-oauth-connections",
]);

// Below `lg` the category list is a native popover opened from the title row, so
// it still opens without JavaScript. Once hydrated it is placed under its button.
function hidePicker(picker: HTMLElement | null) {
  try {
    picker?.hidePopover?.();
  } catch {
    // Older engines throw when the popover is already hidden.
  }
}

/** The sections a category lists for this viewer, in page order. */
export function settingsCategorySubmenu(category: SettingsCategory, canManage: boolean) {
  const submenu = SETTINGS_CATEGORY_SUBMENUS[category];
  return canManage ? submenu : submenu.filter((item) => !managerAnchors.has(item.id));
}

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

export function SettingsCategoryNav({
  activeCategory,
  canManage,
  workspaceSlug,
}: SettingsCategoryNavProps) {
  const pathname = usePathname();
  const router = useRouter();
  const search = useSearchParams().toString();
  const [activeAnchor, setActiveAnchor] = useState<string | null>(null);
  // A sub-nav click or deep link keeps its target highlighted until the reader scrolls.
  const pinnedAnchor = useRef<string | null>(null);
  const outlineContext = useSettingsOutline();
  const { stopNavigation: stopPersonalNavigation, warning: personalWarning } =
    usePersonalSettingsGuard();
  const { blocked: factoryNavigationBlocked, confirmLeave: confirmFactoryLeave } =
    useFactoryManagementLeaveGuard();
  const confirmFactoryHashLeave = useEffectEvent(confirmFactoryLeave);
  useEffect(
    () =>
      registerSettingsLeaveGuard(
        (category, leave) =>
          !(category === "personal" && stopPersonalNavigation()) && confirmFactoryLeave(leave),
      ),
    [confirmFactoryLeave, stopPersonalNavigation],
  );
  const activeSection =
    activeAnchor === "factory-setup" ||
    activeAnchor === "factory-management" ||
    (activeAnchor && isFactoryRowAnchor(activeAnchor))
      ? "factories"
      : activeAnchor;
  const [openCategory, setOpenCategory] = useState<SettingsCategory | null>(null);
  const jumpOpen = openCategory === activeCategory;
  const jumpId = useId();
  const jumpButton = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
  const picker = useRef<HTMLUListElement>(null);
  const pickerButton = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerPlacement, setPickerPlacement] = useState<CSSProperties | null>(null);
  const activeLabel = SETTINGS_CATEGORY_LINKS.find(({ id }) => id === activeCategory)?.label;
  // Rendered from the section registry, not from which sections have streamed in, so the
  // outline is complete on the first paint and does not grow as the page loads.
  const outline =
    outlineContext?.category === activeCategory
      ? outlineContext.items
      : settingsCategorySubmenu(activeCategory, canManage);
  const reachTarget = useCallback((target: HTMLElement) => {
    openSettingsDisclosure(target);
    const heading = target.querySelector<HTMLElement>("[data-settings-heading]");
    heading?.focus({ preventScroll: true });
    pinnedAnchor.current = target.id;
    setActiveAnchor(target.id);
    setOpenCategory(null);
    hidePicker(picker.current);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (target.isConnected) target.scrollIntoView({ block: "start" });
      });
    });
  }, []);

  const categoryIndex = SETTINGS_CATEGORY_LINKS.findIndex(({ id }) => id === activeCategory);
  const stepCategory = (
    offset: -1 | 1,
    key: "[" | "]",
    id: string,
    label: string,
  ): RegisteredShortcut => {
    const target = categoryIndex >= 0 ? SETTINGS_CATEGORY_LINKS[categoryIndex + offset] : undefined;
    return {
      ariaKeyShortcuts: key,
      enabled: Boolean(target),
      id,
      keys: [key],
      label,
      onTrigger: target
        ? () => {
            if (target.id === "personal" && stopPersonalNavigation()) return;
            const leave = () => {
              setOpenCategory(null);
              router.push(`/w/${workspaceSlug}/settings?category=${target.id}`);
            };
            if (confirmFactoryLeave(leave)) leave();
          }
        : undefined,
      section: "page",
      sequence: [key],
    };
  };
  useRegisterShortcuts("settings-categories", [
    stepCategory(-1, "[", "previous-settings-category", "Previous settings category"),
    stepCategory(1, "]", "next-settings-category", "Next settings category"),
  ]);

  useEffect(() => {
    const order = settingsCategorySubmenu(activeCategory, canManage).map(({ id }) => id);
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
      if (
        (target.id === "factory-management" || isFactoryRowAnchor(target.id)) &&
        target.contains(origin)
      ) {
        return;
      }
      if (document.activeElement === origin || document.activeElement === document.body) {
        reachTarget(target);
      }
    }

    function syncActiveHash() {
      const hash = window.location.hash;
      const route = resolveSettingsHashRoute(hash);
      pending = null;
      if (!route || (!canManage && managerAnchors.has(route.anchor))) {
        pinnedAnchor.current = null;
        setActiveAnchor(null);
        syncActiveFromScroll();
        return;
      }
      const next = new URLSearchParams(search);
      next.set("category", route.category);
      const routeHref = `${pathname}?${next}#${route.anchor}`;
      if (
        route.category !== activeCategory &&
        ((route.category === "personal" && stopPersonalNavigation()) ||
          !confirmFactoryHashLeave(() => router.replace(routeHref, { scroll: false })))
      ) {
        const editorHash =
          activeCategory === "workspace" && new URLSearchParams(search).has("manageFactory")
            ? "#factory-management"
            : "";
        window.history.replaceState(null, "", pathname + window.location.search + editorHash);
        return;
      }
      if (route.category !== activeCategory || hash !== `#${route.anchor}`) {
        router.replace(routeHref, { scroll: false });
      }
      if (route.category !== activeCategory) return;
      pinnedAnchor.current = route.anchor;
      setActiveAnchor(route.anchor);
      pending = { id: route.anchor, origin: document.activeElement };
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
  }, [activeCategory, canManage, pathname, reachTarget, router, search, stopPersonalNavigation]);

  return (
    <nav
      aria-label="Settings categories"
      className="row-start-1 col-start-2 mb-3 flex min-w-0 items-center self-start border-b border-border px-1 pb-2 max-lg:self-stretch max-lg:ps-3 max-lg:pe-0 sm:mb-6 sm:pb-3 lg:col-start-1 lg:row-start-2 lg:mb-0 lg:block lg:border-b-0 lg:sticky lg:top-[calc(var(--shell-scroll-padding)+16px)] lg:max-h-[calc(100dvh-var(--shell-scroll-padding)-24px)] lg:overflow-y-auto lg:border-e lg:border-border lg:pb-3 lg:pe-3"
    >
      <button
        aria-controls={pickerId}
        aria-expanded={pickerOpen}
        aria-label={`Settings category: ${activeLabel}`}
        className="ui-button min-h-11 min-w-0 gap-1.5 px-2.5 text-sm touch-manipulation lg:hidden"
        onClick={() => {
          const button = pickerButton.current;
          if (!button || pickerOpen) return;
          const rect = button.getBoundingClientRect();
          const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
          setPickerPlacement({
            bottom: "auto",
            left: "auto",
            maxHeight: Math.max(160, viewportHeight - rect.bottom - 12),
            right: Math.max(8, document.documentElement.clientWidth - rect.right),
            top: rect.bottom + 4,
          });
        }}
        popoverTarget={pickerId}
        ref={pickerButton}
        type="button"
      >
        <span className="truncate">{activeLabel}</span>
        <ChevronDownIcon
          aria-hidden="true"
          className={cn("shrink-0", pickerOpen && "rotate-180")}
        />
      </button>
      <ul
        className="space-y-0.5 max-lg:w-[min(16rem,calc(100vw-2rem))] max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:rounded-overlay max-lg:border max-lg:border-border max-lg:bg-overlay max-lg:p-1 max-lg:text-foreground max-lg:shadow-[var(--shadow-elevated)] lg:static lg:block lg:h-auto lg:w-auto lg:overflow-visible lg:bg-transparent lg:text-inherit"
        id={pickerId}
        onToggle={(event) => {
          const open = event.newState === "open";
          setPickerOpen(open);
          if (!open) setPickerPlacement(null);
        }}
        popover="auto"
        ref={picker}
        style={pickerPlacement ?? undefined}
      >
        {SETTINGS_CATEGORY_LINKS.map((category) => {
          const isActive = category.id === activeCategory;
          return (
            <li
              className={cn(
                "min-w-0",
                category.id === "personal" && "mt-2 border-t border-border pt-1",
              )}
              key={category.id}
            >
              <Link
                aria-current={isActive ? "page" : undefined}
                aria-disabled={factoryNavigationBlocked || undefined}
                className="ui-factory-nav-link flex min-h-11 w-full justify-start whitespace-normal [overflow-wrap:anywhere] lg:min-h-8"
                href={`/w/${workspaceSlug}/settings?category=${category.id}`}
                onFocus={() => preloadSettingsCategory(category.id)}
                onNavigate={(event) => {
                  const close = () => {
                    setOpenCategory(null);
                    hidePicker(picker.current);
                  };
                  const href = `/w/${workspaceSlug}/settings?category=${category.id}`;
                  if (
                    (category.id === "personal" && stopPersonalNavigation()) ||
                    !confirmFactoryLeave(() => {
                      close();
                      router.push(href);
                    })
                  ) {
                    event.preventDefault();
                  } else {
                    close();
                  }
                }}
                onPointerEnter={() => preloadSettingsCategory(category.id)}
              >
                {category.label}
              </Link>
              {category.id === "personal" ? personalWarning : null}
              {isActive && outline.length ? (
                <div
                  className="ms-2 mt-0.5 mb-1"
                  onKeyDown={(event) => {
                    const button = jumpButton.current;
                    if (event.key !== "Escape" || !jumpOpen || !button?.getClientRects().length)
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    setOpenCategory(null);
                    button.focus();
                  }}
                >
                  <button
                    aria-controls={jumpId}
                    aria-expanded={jumpOpen}
                    className="settings-anchor min-h-11 w-full border border-border bg-sheet text-foreground touch-manipulation lg:hidden"
                    onClick={() => setOpenCategory(jumpOpen ? null : category.id)}
                    ref={jumpButton}
                    type="button"
                  >
                    Jump to a section
                    <ChevronDownIcon
                      aria-hidden="true"
                      className={jumpOpen ? "rotate-180" : undefined}
                    />
                  </button>
                  <ul
                    className={cn("space-y-0.5", jumpOpen ? "mt-1 lg:mt-0" : "hidden lg:block")}
                    id={jumpId}
                  >
                    {outline.map((item) => (
                      <li key={item.id}>
                        <a
                          aria-current={item.id === activeSection ? "location" : undefined}
                          className={cn(
                            "ui-factory-nav-link flex min-h-11 w-full whitespace-normal [overflow-wrap:anywhere] lg:min-h-8",
                            // Hover only tints the row; the current section also gets a
                            // foreground marker so the two never look alike.
                            item.id === activeSection &&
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
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
