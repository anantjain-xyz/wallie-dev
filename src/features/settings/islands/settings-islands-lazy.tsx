"use client";

import dynamic from "next/dynamic";

import { SettingsSectionPlaceholders } from "@/features/settings/settings-section-skeleton";

/*
 * Lazy entry points for the Workspace → Integrations, Workspace → Usage and Settings islands.
 * Their editors, contracts and setup checks load in their own chunks instead of the first-load
 * JavaScript of every Workspace area page and Settings, which share these server sections.
 * The server still renders each island, so the first paint is unchanged; on a client-side
 * navigation a placeholder of the section's height holds its place while the chunk loads.
 */

function placeholder(anchor: string) {
  function IslandPlaceholder() {
    return <SettingsSectionPlaceholders anchors={[anchor]} />;
  }
  return IslandPlaceholder;
}

export const GithubIntegrationIsland = dynamic(
  () => import("./integration-islands").then((module) => module.GithubIntegrationIsland),
  { loading: placeholder("github") },
);

export const RepositoryIntegrationIsland = dynamic(
  () => import("./integration-islands").then((module) => module.RepositoryIntegrationIsland),
  { loading: placeholder("repository") },
);

export const LinearIntegrationIsland = dynamic(
  () => import("./integration-islands").then((module) => module.LinearIntegrationIsland),
  { loading: placeholder("linear") },
);

export const VercelIntegrationIsland = dynamic(
  () => import("./integration-islands").then((module) => module.VercelIntegrationIsland),
  { loading: placeholder("sandbox") },
);

export const WorkspaceSecretsIntegrationIsland = dynamic(
  () => import("./integration-islands").then((module) => module.WorkspaceSecretsIntegrationIsland),
  { loading: placeholder("workspace-secrets") },
);

export const RuntimeIntegrationIsland = dynamic(
  () => import("./integration-islands").then((module) => module.RuntimeIntegrationIsland),
  { loading: placeholder("runtime") },
);

export const VerifySetupIsland = dynamic(
  () => import("./setup-usage-islands").then((module) => module.VerifySetupIsland),
  { loading: placeholder("verify") },
);

// These two render inside a server `Section`, so they hold only a quiet status line.
function UsageIslandLoading({ label }: { label: string }) {
  return (
    <p aria-busy="true" className="ui-sheet px-4 py-3 type-body text-muted" role="status">
      Loading {label}…
    </p>
  );
}

export const RunExportsIsland = dynamic(
  () =>
    import("@/features/settings/run-exports-controls").then((module) => module.RunExportsControls),
  // Its dates use the reader's locale, which the server does not know.
  { ssr: false, loading: () => <UsageIslandLoading label="exports" /> },
);

export const MaintenanceIsland = dynamic(
  () => import("@/features/settings/maintenance-panel").then((module) => module.MaintenancePanel),
  { loading: () => <UsageIslandLoading label="maintenance" /> },
);
