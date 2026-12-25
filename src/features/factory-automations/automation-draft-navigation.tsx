"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  canGuardHistoryTraversal,
  useHistoryTraversalGuard,
} from "@/components/app-shell/history-traversal-guard";
import { WorkspaceScopeContext } from "@/components/app-shell/workspace-scope-context";
import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FactorySelector } from "@/features/factories/factory-selector";

const DraftNavigation = createContext<{
  busy: boolean;
  guard: (navigate: () => void, trigger: HTMLElement | null) => void;
  /** The browser Back warning; the pinned bar shows it under its status line. */
  historyNotice: string;
  setBusy: (value: boolean) => void;
  setDirty: (value: boolean) => void;
}>({
  busy: false,
  guard: () => undefined,
  historyNotice: "",
  setBusy: () => undefined,
  setDirty: () => undefined,
});

export const useAutomationDraftNavigation = () => useContext(DraftNavigation);

type Destination = { href: string } | { navigate: () => void } | { traverse: () => Promise<void> };

export function AutomationDraftNavigation({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const dirtyRef = useRef(false);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const [dirty, setDirtyState] = useState(false);
  const [busy, setBusy] = useState(false);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [historyNotice, setHistoryNotice] = useState("");

  function setDirty(value: boolean) {
    if (dirtyRef.current === value) return;
    dirtyRef.current = value;
    setDirtyState(value);
    setHistoryNotice(
      value && !canGuardHistoryTraversal()
        ? "Save your draft before using Back or Forward. This browser may not warn you."
        : "",
    );
  }

  function go(href: string) {
    const url = new URL(href, window.location.href);
    if (url.origin === window.location.origin) {
      startNavigation(url.href);
      router.push(url.pathname + url.search + url.hash);
    } else {
      window.location.assign(url.href);
    }
  }

  const guard = useCallback((continueNavigation: () => void, trigger: HTMLElement | null) => {
    if (!dirtyRef.current) {
      continueNavigation();
      return;
    }
    restoreFocus.current = trigger;
    setDestination({ navigate: continueNavigation });
  }, []);

  useEffect(() => registerWorkspaceNavigationGuard(guard), [guard]);

  useEffect(() => {
    if (!dirty) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    }
    function followLink(event: MouseEvent) {
      if (
        !dirtyRef.current ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest<HTMLAnchorElement>("a[href]");
      if (
        !link ||
        link.hasAttribute("data-guarded-factory-link") ||
        (link.target && link.target !== "_self") ||
        link.hasAttribute("download")
      )
        return;
      const url = new URL(link.href);
      if (url.protocol !== "http:" && url.protocol !== "https:") return;
      if (
        url.origin === window.location.origin &&
        url.pathname === window.location.pathname &&
        url.search === window.location.search
      )
        return;
      event.preventDefault();
      restoreFocus.current = link;
      setDestination({ href: url.href });
    }

    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", followLink, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", followLink, true);
    };
  }, [dirty]);

  useHistoryTraversalGuard(dirty, {
    isDirty: () => dirtyRef.current,
    onHold(traverse) {
      restoreFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setHistoryNotice("");
      setDestination({ traverse });
    },
    onReturning() {
      restoreFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDestination(null);
    },
    onReturnFailed() {
      setHistoryNotice(
        "Could not return through browser history. Your edits are still here; save them before leaving.",
      );
    },
  });

  return (
    <DraftNavigation.Provider value={{ busy, guard, historyNotice, setBusy, setDirty }}>
      {children}
      <DestructiveConfirmationDialog
        actionLabel="Discard changes"
        cancelLabel="Keep editing"
        description="Your unsaved automation changes will be lost. Saved revisions are not affected."
        onConfirm={() => {
          if (!destination) return;
          setDirty(false);
          setDestination(null);
          if ("href" in destination) {
            go(destination.href);
          } else if ("navigate" in destination) {
            destination.navigate();
          } else {
            void destination.traverse().catch(() => {
              setDirty(true);
              setHistoryNotice("Couldn’t navigate. Your edits are still here.");
            });
          }
        }}
        onOpenChange={(open) => {
          if (!open) setDestination(null);
        }}
        open={destination !== null}
        pending={false}
        pendingLabel="Leaving…"
        restoreFocusRef={restoreFocus}
        title="Discard unsaved changes?"
      />
    </DraftNavigation.Provider>
  );
}

export function AutomationFactoryPicker({
  factoryId,
  factories,
  resetParams,
}: {
  factoryId: string;
  factories: readonly FactorySelectionOption[];
  resetParams?: readonly string[];
}) {
  const { busy, guard } = useAutomationDraftNavigation();
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useContext(WorkspaceScopeContext)?.guardedPicker;
  if (!picker?.target || (factories.length <= 1 && !picker.manageFactoriesHref)) return null;

  const guardFromPicker = (navigate: () => void) => guard(navigate, trigger.current);

  return (
    <FactorySelector
      factories={factories}
      manageDisabled={busy}
      onManage={guardFromPicker}
      onSwitch={guardFromPicker}
      resetParams={resetParams}
      selectedValue={factoryId}
      triggerRef={trigger}
    />
  );
}
