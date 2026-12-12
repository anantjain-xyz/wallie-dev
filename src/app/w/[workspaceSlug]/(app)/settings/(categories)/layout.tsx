import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { SettingsFrame } from "@/features/settings/settings-frame";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";

type SettingsCategoriesLayoutProps = {
  children: ReactNode;
  params: Promise<{ workspaceSlug: string }>;
};

/**
 * The Settings frame (title row and outline rail) sits above this group's loading boundary,
 * so it keeps its shape while the sections load. The group keeps the frame off
 * `/settings/automations` and `/settings/factory-definition`, which are Factory pages. The
 * membership and factory reads are the request-cached ones the page and shell also use; the
 * default factory is where old per-factory Settings links go when they name no factory.
 */
export default async function SettingsCategoriesLayout({
  children,
  params,
}: SettingsCategoriesLayoutProps) {
  const { workspaceSlug } = await params;
  const [{ currentMember, workspace }, factories] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug).catch(() => []),
  ]);
  if (!currentMember || !currentMember.is_active || currentMember.kind !== "human") {
    notFound();
  }
  const defaultFactory = factories.find(
    ({ isDefault, status }) => isDefault && status === "active",
  );
  return (
    <SettingsFrame
      canManage={isWorkspaceOperator(currentMember)}
      defaultFactoryId={defaultFactory?.id}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
    >
      {children}
    </SettingsFrame>
  );
}
