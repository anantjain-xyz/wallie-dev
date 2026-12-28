"use client";

import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

const ManagementPanel = lazy(() =>
  import("@/features/settings/workspace-factory-management-panel").then((module) => ({
    default: module.WorkspaceFactoryManagementPanel,
  })),
);
const MembersPanel = lazy(() =>
  import("@/features/settings/workspace-factory-management-panel").then((module) => ({
    default: module.FactoryMembersPanel,
  })),
);
const DetailsPanel = lazy(() =>
  import("@/features/settings/workspace-factory-management-panel").then((module) => ({
    default: module.FactoryDetailsPanel,
  })),
);

class FactoryManagementErrorBoundary extends Component<
  { children: ReactNode; label: string; reloadLabel: string },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;

    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="type-body text-danger" role="alert">
          Could not load {this.props.label}.
        </p>
        <Button
          className="ui-button min-h-11 sm:min-h-9"
          onClick={() => window.location.reload()}
          type="button"
        >
          {this.props.reloadLabel}
        </Button>
      </div>
    );
  }
}

function Island({
  children,
  label,
  reloadLabel,
}: {
  children: ReactNode;
  label: string;
  reloadLabel: string;
}) {
  return (
    <FactoryManagementErrorBoundary label={label} reloadLabel={reloadLabel}>
      <Suspense
        fallback={
          <p className="type-secondary text-muted" role="status">
            Loading {label}…
          </p>
        }
      >
        {children}
      </Suspense>
    </FactoryManagementErrorBoundary>
  );
}

/** Workspace → Factories: an archived factory's restore panel. */
export function WorkspaceFactoryManagementIsland(props: ComponentProps<typeof ManagementPanel>) {
  return (
    <Island label="factory management" reloadLabel="Reload this page">
      <ManagementPanel {...props} />
    </Island>
  );
}

/** Factory → Access: who can use or manage this factory. */
export function FactoryMembersIsland(props: ComponentProps<typeof MembersPanel>) {
  return (
    <Island label="factory members" reloadLabel="Reload page">
      <MembersPanel {...props} />
    </Island>
  );
}

/** Factory → Access: this factory's name, slug and archive. */
export function FactoryDetailsIsland(props: ComponentProps<typeof DetailsPanel>) {
  return (
    <Island label="factory details" reloadLabel="Reload page">
      <DetailsPanel {...props} />
    </Island>
  );
}
