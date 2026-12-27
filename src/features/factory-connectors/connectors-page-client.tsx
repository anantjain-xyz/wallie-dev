"use client";

import dynamic from "next/dynamic";

import { runWorkspaceGuardedNavigation } from "@/components/app-shell/workspace-navigation-guard";
import {
  FactorySelector,
  type FactorySelectorSelection,
} from "@/features/factories/factory-selector";

function guardSwitch(navigate: () => void) {
  runWorkspaceGuardedNavigation(navigate);
}

/**
 * The Connectors page's factory switch. It goes through the workspace
 * navigation guard, which the stage routing section registers while it holds
 * unsaved edits.
 */
export function ConnectorsFactorySwitch(props: FactorySelectorSelection) {
  return (
    <div className="min-w-0">
      <FactorySelector {...props} onManage={guardSwitch} onSwitch={guardSwitch} />
    </div>
  );
}

/**
 * Loaded on demand so the routing form and its leave-guard dialogs stay out of
 * the page's first-load JavaScript.
 */
export const ConnectorsStageRouting = dynamic(
  () => import("./connectors-stage-routing").then((module) => module.ConnectorsStageRouting),
  {
    loading: () => (
      <p aria-busy="true" className="text-xs text-muted" role="status">
        Loading stage routing…
      </p>
    ),
  },
);
