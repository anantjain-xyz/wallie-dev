"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { AccountMenu } from "@/components/app-shell/account-menu";
import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { RouteEntrance } from "@/components/app-shell/navigation-motion";
import {
  LazyCreateSessionDialog,
  NewSessionButton,
} from "@/components/app-shell/new-session-action";
import {
  type SessionsViewPreference,
  useRememberedSessionsView,
} from "@/components/app-shell/sessions-view-preference";
import {
  readSessionLaunchActivation,
  resolveSessionReturnTo,
  sessionLaunchHref,
  withoutSessionLaunch,
} from "@/components/app-shell/shell-navigation";
import { ThemeToggle } from "@/components/app-shell/theme-toggle";
import {
  WorkspaceFactoryPicker,
  workspaceFactoryScopeLabel,
} from "@/components/app-shell/workspace-factory-picker";
import {
  matchWorkspaceLocation,
  readFactoryRequest,
  workspaceScopeHref,
  workspaceScopeLocationKey,
  workspaceScopeOptions,
} from "@/components/app-shell/workspace-location";
import {
  useRememberedWorkspaceScope,
  useWorkspaceScopeSnapshot,
  WorkspaceScopeContext,
} from "@/components/app-shell/workspace-scope-context";
import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import {
  shortcutAriaKeyShortcuts,
  type RegisteredShortcut,
} from "@/components/app-shell/workspace-shortcuts";
import {
  NavigationMenuIcon,
  type ShellNavItem,
  WorkspaceNavLinks,
  WorkspaceSidebar,
  WorkspaceUtilityLinks,
} from "@/components/app-shell/workspace-sidebar";
import {
  WorkspaceSwitcher,
  type WorkspaceSwitcherOption,
} from "@/components/app-shell/workspace-switcher";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { RouteProgressNoticeSlot, useOptionalRouteProgress } from "@/components/ui/route-progress";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import {
  shouldShowOnboardingResumeCta,
  type OnboardingResumeState,
} from "@/features/onboarding/resume";
import type { WorkspaceSummary } from "@/lib/auth";
import { workspaceBasePath, workspaceOnboardingPath, workspaceSessionsPath } from "@/lib/routes";
import {
  interactionRouteTemplateForPath,
  isUnmodifiedPrimaryClick,
  startInteraction,
} from "@/lib/telemetry/interaction-rum";
import { cn } from "@/lib/utils";
import type { SessionCreationPreview } from "@/features/sessions/pending-session-creation";
import type { SessionCreationScope } from "@/features/sessions/create-session-dialog";

const preloadSubNavigation = () => import("@/components/app-shell/workspace-subnavigation");

const LazyWorkspaceSubNavigation = dynamic(
  () => preloadSubNavigation().then((mod) => mod.WorkspaceSubNavigation),
  {
    loading: () => (
      <div
        aria-hidden="true"
        className="border-b border-border bg-sheet md:w-46 md:shrink-0 md:border-r md:border-b-0 md:dark:bg-canvas"
      />
    ),
  },
);

const LazyWorkspaceViewTabs = dynamic(
  () => preloadSubNavigation().then((mod) => mod.WorkspaceViewTabs),
  // Holds the tab row's height so the page doesn't move when the tabs arrive: 44px
  // touch targets below md and on coarse pointers, 40px otherwise.
  {
    loading: () => (
      <div aria-hidden="true" className="h-11 border-b border-border md:h-10 pointer-coarse:h-11" />
    ),
  },
);

type ShellHeaderProps = {
  canManageFactoryDefinition?: boolean;
  factories?: readonly FactorySelectionOption[];
  children?: ReactNode;
  onboarding: OnboardingResumeState | null;
  /** Fixture/test override so chrome can render active nav off real routes. */
  pathnameOverride?: string;
  viewerAvatarUrl: string | null;
  viewerEmail: string | null;
  viewerId: string;
  workspace: WorkspaceSummary;
  workspaceAvatarUrl: string | null;
  workspaceOptions?: readonly WorkspaceSwitcherOption[];
};

function isShellNavIntentPointer(pointerType: string) {
  return pointerType === "" || pointerType === "mouse" || pointerType === "pen";
}

/** Prefetch a top-level workspace route once per `(currentPathname, targetHref)` pair on user intent. */
export function prefetchShellNavHrefOnIntent(
  router: { prefetch?: (href: string, options?: { kind: PrefetchKind }) => void },
  prefetchedKeys: Set<string>,
  currentPathname: string,
  targetHref: string,
): boolean {
  if (currentPathname === targetHref) {
    return false;
  }

  const key = `${currentPathname}->${targetHref}`;
  if (prefetchedKeys.has(key)) {
    return false;
  }

  prefetchedKeys.add(key);
  router.prefetch?.(targetHref, { kind: PrefetchKind.FULL });
  return true;
}

export function ShellHeader({
  canManageFactoryDefinition = false,
  factories = [],
  children,
  onboarding,
  pathnameOverride,
  viewerAvatarUrl,
  viewerEmail,
  viewerId,
  workspace,
  workspaceAvatarUrl,
  workspaceOptions = [],
}: ShellHeaderProps) {
  const routedPathname = usePathname();
  const pathname = pathnameOverride ?? routedPathname ?? workspaceBasePath(workspace.slug);
  const searchParams = useSearchParams();
  const returnValues = searchParams?.getAll("returnTo");
  const returnParam = returnValues?.length === 1 ? returnValues[0] : null;
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const shouldResumeSetup = shouldShowOnboardingResumeCta(onboarding);
  const onboardingHref = workspaceOnboardingPath(workspace.slug);
  const setupLabel = canManageFactoryDefinition
    ? onboarding?.status === "not_started"
      ? "Start setup"
      : "Resume setup"
    : "View setup";
  const setupReason = canManageFactoryDefinition
    ? "Finish workspace setup to start a session."
    : "Ask a workspace owner or admin to finish setup.";
  const setupReasonId = useId();
  const headerRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const wideContent = pathname.startsWith(`${workspaceSessionsPath(workspace.slug)}/`);
  const sidebarMediaQuery = wideContent ? "(min-width: 80rem)" : "(min-width: 64rem)";
  const search = searchParams?.toString() ?? "";
  const locationKey = search ? `${pathname}?${search}` : pathname;
  const pipelineHref = workspaceBasePath(workspace.slug);
  const sessionsHref = workspaceSessionsPath(workspace.slug);
  const location = matchWorkspaceLocation(pathname, workspace.slug);
  const activeSessionsView: SessionsViewPreference | null =
    location?.route === "board"
      ? "board"
      : location?.route === "sessions" && !location.detail && searchParams?.get("create") !== "1"
        ? "list"
        : null;
  const factoryRequest = readFactoryRequest(searchParams);
  const scopeLocationKey = workspaceScopeLocationKey(
    pathname,
    location?.detail ? undefined : factoryRequest,
  );
  const { snapshot, publish } = useWorkspaceScopeSnapshot(viewerId, workspace.id, scopeLocationKey);
  const currentFactories = snapshot?.factories ?? factories;
  const scopeChoices =
    location && snapshot ? workspaceScopeOptions(location, currentFactories) : [];
  const visibleFactoryCount =
    location?.route === "automations" ? scopeChoices.length : currentFactories.length;
  const manageFactoriesHref = scopeChoices.length ? snapshot?.manageFactoriesHref : undefined;
  const scoped = useMemo(
    () => snapshot?.scope ?? { kind: "global" as const },
    [snapshot?.scope],
  );
  const factoryLabel = workspaceFactoryScopeLabel(
    scoped,
    visibleFactoryCount,
    scopeChoices.length > 0,
  );
  const isArchivedScope =
    snapshot?.picker === "locked" &&
    scoped.kind === "factory" &&
    scoped.factory.status === "archived";
  const globalScope = location?.mode === "global";
  const remembered = useRememberedWorkspaceScope({
    factories: currentFactories,
    snapshot,
    viewerId,
    workspaceId: workspace.id,
  });
  const preferredSessionsView = useRememberedSessionsView(activeSessionsView);
  const { activeItem, groups, sidebar, tabs } = getGroupedWorkspaceNavigation({
    canManageDefinition: canManageFactoryDefinition,
    factories: currentFactories,
    pathname,
    preferRememberedScope: globalScope,
    preferredSessionsView,
    returnTo: returnParam,
    scope: globalScope ? remembered : scoped,
    workspaceSlug: workspace.slug,
  });
  const [guardedPickerTarget, setGuardedPickerTarget] = useState<HTMLDivElement | null>(null);
  const scopeContext = useMemo(
    () => ({
      guardedPicker:
        snapshot?.picker === "guarded"
          ? { target: guardedPickerTarget, manageFactoriesHref }
          : null,
      ownsPicker: snapshot?.picker === "header",
      publish,
    }),
    [guardedPickerTarget, manageFactoriesHref, publish, snapshot?.picker],
  );
  const [drawerLocation, setDrawerLocation] = useState<string | null>(null);
  const drawerOpen = drawerLocation === locationKey;
  if (drawerLocation !== null && !drawerOpen) setDrawerLocation(null);

  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const root = document.documentElement;
    const measure = () => {
      root.style.setProperty(
        "--shell-scroll-padding",
        `${header.getBoundingClientRect().height}px`,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--shell-scroll-padding");
    };
  }, []);

  useEffect(() => {
    const desktop = window.matchMedia(sidebarMediaQuery);
    const closeDrawer = () => {
      if (desktop.matches) setDrawerLocation(null);
    };
    desktop.addEventListener("change", closeDrawer);
    return () => desktop.removeEventListener("change", closeDrawer);
  }, [sidebarMediaQuery]);

  const sessionsBrowse = location?.destination === "sessions" && !location.detail;
  const primaryLaunch =
    (sessionsBrowse || location?.route === "inbox") &&
    !shouldResumeSetup &&
    !(scoped.kind === "all" && visibleFactoryCount === 0);
  const scopeMode = location?.mode;
  const browseCreationScope = useMemo<SessionCreationScope | null>(() => {
    if (!scopeMode || scopeMode === "global") return { kind: "all" };
    const scope = snapshot?.scope;
    if (!scope || scope.kind === "resource-pending") return null;
    if (scope.kind === "factory") {
      const { id, name, status } = scope.factory;
      return status === "active"
        ? { kind: "factory", factory: { id, name } }
        : { kind: "unavailable" };
    }
    return { kind: scope.kind === "unavailable" ? "unavailable" : "all" };
  }, [scopeMode, snapshot]);
  const createFromUrl = sessionsBrowse && searchParams?.get("create") === "1";
  const urlWorkflowActivation = createFromUrl
    ? readSessionLaunchActivation(searchParams)
    : undefined;
  const composerKey = `${viewerId}:${workspace.id}`;
  const committedLocation = useRef(locationKey);
  const [userCreateOwner, setUserCreateOwner] = useState<{ key: string; location: string } | null>(
    null,
  );
  const [recoverableLaunch, setRecoverableLaunch] = useState<{
    composerKey: string;
    location: string;
    activationId?: string | null;
    returnTo: string | null;
  } | null>(null);
  const ownedLaunch = recoverableLaunch?.composerKey === composerKey ? recoverableLaunch : null;
  const launchOnLocation = ownedLaunch?.location === locationKey ? ownedLaunch : null;
  if (recoverableLaunch && (!ownedLaunch || (!createFromUrl && !launchOnLocation))) {
    setRecoverableLaunch(null);
  }
  const clearRecoverableLaunch = useCallback(() => setRecoverableLaunch(null), []);
  const requestedWorkflow = createFromUrl ? urlWorkflowActivation : launchOnLocation?.activationId;
  const wantsLaunch = createFromUrl || Boolean(launchOnLocation);
  const launchScope = useMemo<SessionCreationScope | null>(() => {
    if (!wantsLaunch || !sessionsBrowse || !snapshot) return null;
    if (browseCreationScope?.kind === "factory") {
      return { kind: "pinned", factory: browseCreationScope.factory };
    }
    return snapshot.scope.kind === "all" &&
      requestedWorkflow === undefined &&
      snapshot.factories.some(({ status }) => status === "active")
      ? { kind: "all" }
      : null;
  }, [browseCreationScope, requestedWorkflow, sessionsBrowse, snapshot, wantsLaunch]);
  const launchFromUrl = createFromUrl && launchScope !== null;
  const returnTo = launchFromUrl
    ? resolveSessionReturnTo(returnParam, workspace.slug)
    : launchScope
      ? (launchOnLocation?.returnTo ?? null)
      : null;
  const workflowLaunchActivationId = launchScope ? requestedWorkflow : undefined;
  const launchKey = JSON.stringify({ workflowLaunchActivationId, returnTo });
  const creationScope = launchScope ?? browseCreationScope;
  const creationFactoryId =
    creationScope?.kind === "factory" || creationScope?.kind === "pinned"
      ? creationScope.factory.id
      : undefined;
  const creationFactoryQuery = creationFactoryId ?? creationScope?.kind;
  const createUrlKey = JSON.stringify([composerKey, pathname, creationFactoryQuery, launchKey]);
  const [dismissedCreateUrlKey, setDismissedCreateUrlKey] = useState<string | null>(null);
  if (!createFromUrl && dismissedCreateUrlKey) setDismissedCreateUrlKey(null);
  const ownsOpenDialog =
    userCreateOwner?.key === composerKey && userCreateOwner.location === locationKey;
  if (userCreateOwner !== null && (!ownsOpenDialog || !creationScope)) {
    setUserCreateOwner(null);
  }
  const createDisabledReason = shouldResumeSetup
    ? setupReason
    : !creationScope
      ? "This page’s factory isn’t available."
      : undefined;
  const createOpen =
    !createDisabledReason &&
    (ownsOpenDialog || (launchFromUrl && dismissedCreateUrlKey !== createUrlKey));
  const previewLocationKey = createDisabledReason
    ? null
    : launchScope
      ? createUrlKey
      : JSON.stringify([composerKey, locationKey, creationFactoryQuery]);
  const [creationPreview, setCreationPreview] = useState<{
    locationKey: string;
    preview: SessionCreationPreview;
  } | null>(null);
  const visibleCreationPreview =
    creationPreview?.locationKey === previewLocationKey ? creationPreview.preview : null;
  if (creationPreview && !visibleCreationPreview) setCreationPreview(null);
  const handleCreationPreview = useCallback(
    (preview: SessionCreationPreview | null) => {
      setCreationPreview(
        preview && previewLocationKey ? { locationKey: previewLocationKey, preview } : null,
      );
    },
    [previewLocationKey],
  );
  const handleCreateReopen = useCallback(
    (submittedFactoryId?: string) => {
      if (!submittedFactoryId) {
        setUserCreateOwner({ key: composerKey, location: committedLocation.current });
        return;
      }
      const href = sessionLaunchHref(
        workspace.slug,
        submittedFactoryId,
        returnTo ?? undefined,
        workflowLaunchActivationId ?? undefined,
      );
      const recoveryKey = JSON.stringify([
        composerKey,
        sessionsHref,
        submittedFactoryId,
        launchKey,
      ]);
      setDismissedCreateUrlKey((dismissed) => (dismissed === recoveryKey ? null : dismissed));
      startNavigation(href);
      router.push(href);
    },
    [
      composerKey,
      launchKey,
      returnTo,
      router,
      sessionsHref,
      startNavigation,
      workflowLaunchActivationId,
      workspace.slug,
    ],
  );
  const [mountedComposer, setMountedComposer] = useState<{
    key: string;
    scope: SessionCreationScope;
  } | null>(null);
  if (
    creationScope &&
    (createOpen || mountedComposer?.key === composerKey) &&
    (mountedComposer?.key !== composerKey || mountedComposer.scope !== creationScope)
  )
    setMountedComposer({ key: composerKey, scope: creationScope });
  const createTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pendingCreateFocus = useRef<{ location: string; preferLauncher: boolean } | null>(null);
  const prefetchedNavKeysRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (shouldResumeSetup && createFromUrl) {
      router.replace(onboardingHref);
    }
  }, [createFromUrl, onboardingHref, router, shouldResumeSetup]);

  const restoreCreateFocus = useCallback(() => {
    const pending = pendingCreateFocus.current;
    if (pending?.location !== committedLocation.current) return;
    const target =
      (pending.preferLauncher && !createTriggerRef.current?.disabled
        ? createTriggerRef.current
        : null) ?? mainRef.current;
    target?.focus({ preventScroll: true });
    if (target === document.activeElement) pendingCreateFocus.current = null;
  }, []);

  const handleCreateCloseAutoFocus = useCallback(() => {
    requestAnimationFrame(restoreCreateFocus);
  }, [restoreCreateFocus]);

  useEffect(() => {
    committedLocation.current = locationKey;
    if (pendingCreateFocus.current?.location !== locationKey) return;
    const frame = requestAnimationFrame(restoreCreateFocus);
    return () => cancelAnimationFrame(frame);
  }, [locationKey, restoreCreateFocus]);

  const handleCreateClose = useCallback(
    (reason?: "preview") => {
      setUserCreateOwner(null);
      const cleanHref = launchFromUrl ? withoutSessionLaunch(pathname, search) : locationKey;
      if (launchFromUrl) {
        setDismissedCreateUrlKey(createUrlKey);
      }
      if (reason === "preview") {
        if (launchFromUrl) {
          setRecoverableLaunch({
            composerKey,
            location: cleanHref,
            activationId: urlWorkflowActivation,
            returnTo,
          });
          router.replace(cleanHref, { scroll: false });
        }
        return;
      }
      const destination =
        returnTo ??
        (launchFromUrl && pathname !== sessionsHref
          ? workspaceSessionsPath(workspace.slug, { factory: creationFactoryQuery })
          : cleanHref + window.location.hash);
      clearRecoverableLaunch();
      const focusLocation = destination.split("#", 1)[0];
      pendingCreateFocus.current = { location: focusLocation, preferLauncher: !returnTo };
      if (!launchFromUrl && focusLocation === locationKey) return;
      router.replace(destination, { scroll: destination.split(/[?#]/u, 1)[0] !== pathname });
    },
    [
      clearRecoverableLaunch,
      composerKey,
      createUrlKey,
      creationFactoryQuery,
      launchFromUrl,
      locationKey,
      pathname,
      returnTo,
      router,
      search,
      sessionsHref,
      urlWorkflowActivation,
      workspace.slug,
    ],
  );

  function handleNavClick(event: MouseEvent<HTMLAnchorElement>, mobile: boolean) {
    if (!isUnmodifiedPrimaryClick(event)) return;
    visibleCreationPreview?.dismiss();
    if (mobile) setDrawerLocation(null);
  }

  function navPrefetchHandlers(targetHref: string, preloadSubNav = false) {
    const triggerPrefetch = () => {
      if (preloadSubNav) void preloadSubNavigation();
      prefetchedNavKeysRef.current ??= new Set<string>();
      prefetchShellNavHrefOnIntent(router, prefetchedNavKeysRef.current, pathname, targetHref);
    };

    return {
      onFocus: triggerPrefetch,
      onPointerEnter: (event: PointerEvent<HTMLAnchorElement>) => {
        if (isShellNavIntentPointer(event.pointerType)) {
          triggerPrefetch();
        }
      },
    };
  }

  function navLinkProps(item: ShellNavItem, mobile = false) {
    const { href, id } = item;
    const skipPrefetch = id === "inbox" || id === "insights";
    return {
      href,
      // From the pipeline, load the real page ahead of the click. The default
      // stops at loading.tsx, and prefetching every page from every page
      // competes with opening a session.
      prefetch: skipPrefetch
        ? false
        : item !== activeItem && pathname === pipelineHref
          ? true
          : undefined,
      onClick: (event: MouseEvent<HTMLAnchorElement>) => handleNavClick(event, mobile),
      ...(skipPrefetch ? {} : navPrefetchHandlers(href, id === "factory")),
    };
  }
  const scopedPipelineHref = workspaceScopeHref(
    "board",
    workspace.slug,
    globalScope ? remembered : scoped,
    globalScope,
  );

  const openNewSession = useCallback(() => {
    if (createDisabledReason) return;
    startInteraction("open_create_dialog", interactionRouteTemplateForPath(pathname));
    setUserCreateOwner({ key: composerKey, location: locationKey });
  }, [composerKey, createDisabledReason, locationKey, pathname]);

  const navigateToHref = useCallback(
    (href: string) => {
      if (href === locationKey) return;
      visibleCreationPreview?.dismiss();
      startNavigation(href);
      router.push(href);
    },
    [locationKey, router, startNavigation, visibleCreationPreview],
  );

  const shellShortcuts = useMemo<RegisteredShortcut[]>(() => {
    const activeScope = globalScope ? remembered : scoped;
    const destinationHref = (id: ShellNavItem["id"]) =>
      sidebar.find((item) => item.id === id)?.href;
    const navigationShortcut = (
      id: string,
      label: string,
      keys: readonly string[],
      href: string | undefined,
    ): RegisteredShortcut => ({
      ariaKeyShortcuts: shortcutAriaKeyShortcuts(keys.map((key) => key.toLowerCase())),
      id,
      keys,
      label,
      onTrigger: href ? () => navigateToHref(href) : undefined,
      section: "navigation",
      sequence: keys.map((key) => key.toLowerCase()),
    });
    const shortcuts: RegisteredShortcut[] = [
      {
        ariaKeyShortcuts: "c",
        enabled: !createDisabledReason,
        id: "new-session",
        keys: ["C"],
        label: "New session",
        onTrigger: openNewSession,
        section: "actions",
        sequence: ["c"],
      },
      navigationShortcut("nav-inbox", "Inbox", ["G", "I"], destinationHref("inbox")),
      navigationShortcut("nav-sessions", "Sessions", ["G", "S"], destinationHref("sessions")),
      navigationShortcut("nav-board", "Sessions Board", ["G", "B"], scopedPipelineHref),
      navigationShortcut(
        "nav-list",
        "Sessions List",
        ["G", "L"],
        workspaceScopeHref("sessions", workspace.slug, activeScope, globalScope),
      ),
      navigationShortcut("nav-insights", "Insights", ["G", "N"], destinationHref("insights")),
      navigationShortcut(
        "nav-runs",
        "Runs",
        ["G", "R"],
        workspaceScopeHref("runs", workspace.slug, activeScope, globalScope),
      ),
      navigationShortcut("nav-factory", "Factory", ["G", "F"], destinationHref("factory")),
      navigationShortcut("nav-settings", "Settings", ["G", ","], destinationHref("settings")),
    ];

    if (tabs.length > 1) {
      const activeIndex = tabs.findIndex((tab) => tab.active);
      const previous = activeIndex > 0 ? tabs[activeIndex - 1] : undefined;
      const next = activeIndex >= 0 ? tabs[activeIndex + 1] : undefined;
      shortcuts.push(
        {
          ariaKeyShortcuts: "[",
          enabled: Boolean(previous),
          id: "previous-tab",
          keys: ["["],
          label: "Previous tab",
          onTrigger: previous ? () => navigateToHref(previous.href) : undefined,
          section: "page",
          sequence: ["["],
        },
        {
          ariaKeyShortcuts: "]",
          enabled: Boolean(next),
          id: "next-tab",
          keys: ["]"],
          label: "Next tab",
          onTrigger: next ? () => navigateToHref(next.href) : undefined,
          section: "page",
          sequence: ["]"],
        },
      );
    }

    return shortcuts;
  }, [
    createDisabledReason,
    globalScope,
    navigateToHref,
    openNewSession,
    remembered,
    scoped,
    scopedPipelineHref,
    sidebar,
    tabs,
    workspace.slug,
  ]);

  const mainBody = (
    <>
      {isArchivedScope ? (
        <p className="border-b border-border px-4 py-2 type-secondary text-muted sm:px-6">
          This factory is archived.
        </p>
      ) : null}
      {visibleCreationPreview?.content}
      <div
        className={visibleCreationPreview ? "hidden" : "contents"}
        hidden={Boolean(visibleCreationPreview)}
      >
        {children}
      </div>
    </>
  );

  return (
    <WorkspaceScopeContext.Provider value={scopeContext}>
      <WorkspaceShortcutsProvider pathname={pathname} shortcuts={shellShortcuts}>
        <div className="flex min-h-[100svh] min-w-0 flex-col bg-sheet">
          <header
            className="ui-shell-header sticky top-0 z-20 min-w-0 border-b border-border bg-sheet"
            data-shell-header=""
            ref={headerRef}
          >
            <div className="ui-shell-header-inset">
              <div className="flex min-w-0 flex-wrap items-center gap-x-0.5 sm:min-h-12 sm:flex-nowrap sm:gap-x-1">
                <Dialog
                  open={drawerOpen}
                  onOpenChange={(open) => setDrawerLocation(open ? locationKey : null)}
                >
                  <DialogTrigger asChild>
                    <button
                      type="button"
                      aria-label={`Workspace navigation: ${activeItem?.label ?? "Pages"}`}
                      className={cn(
                        "ui-shell-nav-link size-11 justify-center px-2",
                        wideContent ? "xl:hidden" : "lg:hidden",
                      )}
                    >
                      <NavigationMenuIcon />
                    </button>
                  </DialogTrigger>
                  <DialogContent
                    bodyClassName="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-1"
                    closeLabel="Close navigation"
                    onCloseAutoFocus={(event) => {
                      if (!window.matchMedia(sidebarMediaQuery).matches) return;
                      event.preventDefault();
                      const activeLink =
                        sidebarRef.current?.querySelector<HTMLAnchorElement>(
                          '[aria-current="page"]',
                        );
                      (activeLink ?? mainRef.current)?.focus();
                    }}
                    title="Workspace pages"
                    variant="navigation"
                  >
                    <nav aria-label="Workspace navigation" className="flex flex-1 flex-col gap-4">
                      <dl className="grid min-w-0 grid-cols-2 gap-3 border-y border-border p-2.5">
                        <div className={factoryLabel ? "min-w-0" : "col-span-full min-w-0"}>
                          <dt className="type-secondary text-muted">Workspace</dt>
                          <dd className="ui-shell-scope-value">{workspace.name}</dd>
                        </div>
                        {factoryLabel ? (
                          <div className="min-w-0">
                            <dt className="type-secondary text-muted">Factory</dt>
                            <dd className="ui-shell-scope-value">{factoryLabel}</dd>
                          </div>
                        ) : null}
                      </dl>
                      <WorkspaceNavLinks
                        getLinkProps={(item) => navLinkProps(item, true)}
                        items={sidebar}
                        mobile
                      />
                    </nav>
                    <WorkspaceUtilityLinks mobile />
                  </DialogContent>
                </Dialog>
                <WorkspaceSwitcher
                  active={workspace}
                  avatarUrl={workspaceAvatarUrl}
                  currentPipelineLink={{
                    href: scopedPipelineHref,
                    ...navPrefetchHandlers(scopedPipelineHref),
                    onClick: (event) => {
                      if (isUnmodifiedPrimaryClick(event)) visibleCreationPreview?.dismiss();
                    },
                  }}
                  options={workspaceOptions}
                />
                {location && snapshot ? (
                  <WorkspaceFactoryPicker
                    allowAll={location.mode === "aggregate" && !location.detail}
                    choices={scopeChoices}
                    guardTarget={snapshot.picker === "guarded" ? setGuardedPickerTarget : undefined}
                    manageFactoriesHref={manageFactoriesHref}
                    picker={snapshot.picker}
                    resetParams={snapshot.resetParams}
                    scope={scoped}
                    visibleFactoryCount={visibleFactoryCount}
                  />
                ) : null}
                <div className="ui-shell-actions">
                  <NewSessionButton
                    appearance={primaryLaunch ? "primary" : "quiet"}
                    describedBy={shouldResumeSetup ? setupReasonId : undefined}
                    disabledReason={createDisabledReason}
                    factoryId={creationFactoryId}
                    onOpen={() => setUserCreateOwner({ key: composerKey, location: locationKey })}
                    pathname={pathname}
                    ref={createTriggerRef}
                    userId={viewerId}
                    workspaceId={workspace.id}
                  />
                  <div className="ml-auto flex items-center gap-1 [&_.ui-icon-button]:border-transparent [&_.ui-icon-button:not(:hover)]:bg-transparent">
                    <ThemeToggle />
                    <AccountMenu avatarUrl={viewerAvatarUrl} email={viewerEmail} />
                  </div>
                </div>
              </div>
              {shouldResumeSetup ? (
                <div className="flex items-center justify-between gap-3 border-t border-border">
                  <p id={setupReasonId} className="type-secondary py-1.5 text-muted">
                    {setupReason}
                  </p>
                  <Link
                    aria-describedby={setupReasonId}
                    className="ui-link-action shrink-0"
                    href={onboardingHref}
                  >
                    {setupLabel}
                  </Link>
                </div>
              ) : null}
              <RouteProgressNoticeSlot />
            </div>
          </header>

          <div className="flex min-w-0 flex-1">
            <WorkspaceSidebar
              getLinkProps={navLinkProps}
              items={sidebar}
              pathname={pathname}
              sidebarRef={sidebarRef}
              wideContent={wideContent}
            />
            <main
              id="main-content"
              tabIndex={-1}
              className="min-w-0 flex-1 outline-none pb-[env(safe-area-inset-bottom)]"
              ref={mainRef}
            >
              <RouteEntrance pathname={pathname} />
              {activeItem && groups.length > 0 ? (
                <div className="flex min-w-0 flex-1 flex-col md:min-h-[calc(100svh-var(--shell-scroll-padding))] md:flex-row">
                  <LazyWorkspaceSubNavigation groups={groups} label={activeItem.label} />
                  <div className="min-w-0 flex-1">{mainBody}</div>
                </div>
              ) : activeItem && tabs.length > 0 ? (
                <>
                  <LazyWorkspaceViewTabs
                    label={activeItem.label}
                    tabs={tabs}
                    // A run page is the one Insights page in the wider "On this page" frame.
                    wide={location?.route === "runs" && location.detail}
                  />
                  {mainBody}
                </>
              ) : (
                mainBody
              )}
            </main>
          </div>
        </div>

        {mountedComposer?.key === composerKey ? (
          <LazyCreateSessionDialog
            key={composerKey}
            creationContextKey={scopeLocationKey}
            creationScope={mountedComposer.scope}
            launchKey={launchKey}
            open={createOpen}
            onClose={handleCreateClose}
            onCloseAutoFocus={handleCreateCloseAutoFocus}
            onDraftReset={clearRecoverableLaunch}
            onPreviewChange={handleCreationPreview}
            onReopen={handleCreateReopen}
            userId={viewerId}
            workspaceId={workspace.id}
            workspaceSlug={workspace.slug}
            workflowLaunchActivationId={workflowLaunchActivationId}
          />
        ) : null}
      </WorkspaceShortcutsProvider>
    </WorkspaceScopeContext.Provider>
  );
}
