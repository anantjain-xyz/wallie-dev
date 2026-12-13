"use client";

import { useEffect, useEffectEvent, type ReactNode } from "react";

import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import { useFactoryPageLeaveGuard } from "@/features/factories/use-factory-page-leave-guard";
import {
  FactoryManagementNavigation,
  useFactoryManagementLeaveGuard,
} from "@/features/settings/islands/factory-management-navigation";
import {
  UnsavedEditsProvider,
  useUnsavedEditsBlocked,
} from "@/features/settings/unsaved-edits-navigation";
import { openSettingsDisclosure } from "@/features/settings/settings-disclosure";
import { registerSettingsLeaveGuard } from "@/features/settings/settings-leave-guard";

export const WORKSPACE_AREA_SECTIONS_ID = "workspace-sections";

/** The reader acting on the page ends re-reaching a linked section that was replaced. */
const RELEASE_EVENTS = ["keydown", "pointerdown", "touchmove", "wheel"] as const;

/**
 * Opens and scrolls to the section a `#hash` names once it has rendered (sections stream in
 * behind Suspense), as the Settings outline does for its anchors. Anchor ids are the ones these
 * sections had on Settings, so an old `/settings#members` link (forwarded by
 * `settings-section-homes.ts`) and `/workspace/members#members` land the same way.
 */
function workspaceSectionForHash(hash: string, root: ParentNode): HTMLElement | null {
  let id: string;
  try {
    id = decodeURIComponent(hash.replace(/^#/u, ""));
  } catch {
    return null;
  }
  if (!id) return null;
  const target = root.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
  return target && !target.closest("[hidden]") ? target : null;
}

export function reachWorkspaceSectionHash(
  hash: string,
  root: ParentNode = document,
): HTMLElement | null {
  const target = workspaceSectionForHash(hash, root);
  if (!target) return null;
  openSettingsDisclosure(target);
  target.querySelector<HTMLElement>("[data-settings-heading]")?.focus({ preventScroll: true });
  window.requestAnimationFrame(() => {
    if (target.isConnected) target.scrollIntoView({ block: "start" });
  });
  return target;
}

function WorkspaceAreaGuards() {
  const { confirmLeave } = useFactoryManagementLeaveGuard();
  // The default factory's editors on Integrations (agent runtime, execution policy, and the
  // factory settings draft) report unsaved or saving edits through `useReportUnsavedEdits`.
  // While they do, ask before any way off the page: links (sidebar, drawer, Workspace pages,
  // in-page), shell navigation, reload or close, and Back/Forward.
  const { dialog, historyNotice } = useFactoryPageLeaveGuard(useUnsavedEditsBlocked(), "", {
    description: "Your unsaved changes on this page will be lost.",
  });

  // The drawer's Settings and Workspace links, and keyboard navigation, ask before leaving
  // unsaved factory management edits.
  // Registered once, so the page guard above, which registers while edits are unsaved, stays
  // the latest workspace navigation guard and is the one asked.
  const confirmFactoryLeave = useEffectEvent(confirmLeave);
  useEffect(() => {
    const unregister = registerSettingsLeaveGuard((_target, leave) => confirmFactoryLeave(leave));
    const unregisterNavigation = registerWorkspaceNavigationGuard((navigate) => {
      if (confirmFactoryLeave(navigate)) navigate();
    });
    return () => {
      unregisterNavigation();
      unregister();
    };
  }, []);

  useEffect(() => {
    const sections = document.getElementById(WORKSPACE_AREA_SECTIONS_ID) ?? document.body;
    let pending: { hash: string; origin: Element | null } | null = null;
    // The section a hash last focused. A lazy island (`settings-islands-lazy.tsx`) can replace
    // its server-rendered section once its chunk loads, which drops focus to the body; the
    // replacement is reached again until the reader first acts on the page.
    let reached: { hash: string; target: HTMLElement } | null = null;
    const reachPending = () => {
      if (!pending) return;
      const { hash, origin } = pending;
      const target = workspaceSectionForHash(hash, sections);
      if (!target) return;
      pending = null;
      // A control inside the section (the factory Manage toggle) moved the hash: keep its focus.
      if (origin && target.contains(origin)) return;
      if (document.activeElement === origin || document.activeElement === document.body) {
        const section = reachWorkspaceSectionHash(hash, sections);
        reached = section ? { hash, target: section } : null;
      }
    };
    const reachReplaced = () => {
      if (!reached || document.activeElement !== document.body) return;
      if (reached.target.isConnected && !reached.target.closest("[hidden]")) return;
      const target = workspaceSectionForHash(reached.hash, sections);
      if (!target || target === reached.target) return;
      reached = { hash: reached.hash, target };
      reachWorkspaceSectionHash(reached.hash, sections);
    };
    const onMutation = () => {
      reachPending();
      reachReplaced();
    };
    const syncHash = () => {
      reached = null;
      pending = window.location.hash
        ? { hash: window.location.hash, origin: document.activeElement }
        : null;
      reachPending();
    };
    const release = () => {
      reached = null;
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    const releaseOptions = { capture: true, passive: true } as const;
    for (const type of RELEASE_EVENTS) window.addEventListener(type, release, releaseOptions);
    const observer = new MutationObserver(onMutation);
    observer.observe(sections, {
      attributes: true,
      attributeFilter: ["hidden"],
      childList: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
      window.removeEventListener("hashchange", syncHash);
      for (const type of RELEASE_EVENTS) window.removeEventListener(type, release, releaseOptions);
    };
  }, []);

  return (
    <>
      {dialog}
      {historyNotice ? (
        <p className="mb-3 type-secondary text-muted" role="status">
          {historyNotice}
        </p>
      ) : null}
    </>
  );
}

/** The leave guards and hash handling the Workspace area pages share with Settings. */
export function WorkspaceAreaNavigation({ children }: { children: ReactNode }) {
  return (
    <UnsavedEditsProvider>
      <FactoryManagementNavigation>
        <WorkspaceAreaGuards />
        {children}
      </FactoryManagementNavigation>
    </UnsavedEditsProvider>
  );
}
