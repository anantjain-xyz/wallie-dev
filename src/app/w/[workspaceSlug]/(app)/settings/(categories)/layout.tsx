import { notFound } from "next/navigation";
import type { ReactNode } from "react";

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
 * The Settings frame (title row and category rail) sits above this group's loading
 * boundary, so it keeps its shape while a category's sections load. The Factory pages that
 * once lived beside it (`/settings/automations`, `/settings/factory-definition`) are now
 * `/automations` and `/definition`, and next.config redirects the old URLs. The membership
 * read is the request-cached one the page loader also uses.
 */
export default async function SettingsCategoriesLayout({
  children,
  params,
}: SettingsCategoriesLayoutProps) {
  const { workspaceSlug } = await params;
  const { currentMember, workspace } = await loadAuthenticatedWorkspaceContext(workspaceSlug);
  if (!currentMember || !currentMember.is_active || currentMember.kind !== "human") {
    notFound();
  }
  return (
    <SettingsFrame
      canManage={isWorkspaceOperator(currentMember)}
      role={currentMember.role}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
    >
      {children}
    </SettingsFrame>
  );
}
