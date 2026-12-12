"use client";

import Link from "next/link";

import { useFactorySettings } from "@/features/settings/factory-settings";
import { workspacePoliciesPath } from "@/lib/routes";

/**
 * Workspace → Integrations edits the default factory's policies only. Point
 * owners and admins at that factory's Policies page, where every factory's
 * policies live. Legacy workspaces without a factory definition keep editing
 * workspace-wide policies here, so they get no pointer.
 */
export function FactoryPoliciesPointer({
  defaultFactoryId,
  factoryName,
  workspaceSlug,
}: {
  defaultFactoryId?: string;
  factoryName?: string;
  workspaceSlug: string;
}) {
  const settings = useFactorySettings();
  if (!settings?.canManage || settings.phase !== "ready" || !defaultFactoryId) return null;
  const holding = settings.busy || Object.keys(settings.dirtySections).length > 0;
  const name = factoryName ?? "the default factory";
  return (
    <p className="type-secondary text-muted">
      These policies apply only to {name}, the default factory. Each factory now has its own
      Policies page under Factory → Environment.{" "}
      {holding ? (
        "Save or discard your edits here first."
      ) : (
        <Link
          className="text-accent underline underline-offset-2"
          href={workspacePoliciesPath(workspaceSlug, { factory: defaultFactoryId })}
          prefetch={false}
        >
          Open {name} policies
        </Link>
      )}
    </p>
  );
}
