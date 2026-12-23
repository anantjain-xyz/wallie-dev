import type { ReactNode } from "react";

import { AppShell } from "@/components/app-shell/app-shell";
import { loadWorkspaceSwitcherOptions } from "@/components/app-shell/workspace-switcher-data";
import { DictationAvailabilityProvider } from "@/components/dictation/dictation-availability-context";
import { BotUnreadProvider } from "@/features/bots/bot-unread-context";
import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { activeFactoryOptions } from "@/features/factories/factory-selection";
import { InboxFaviconBadge } from "@/features/factory-inbox/inbox-favicon-badge";
import { InboxPendingProvider } from "@/features/factory-inbox/inbox-pending-context";
import { SessionSidebarProvider } from "@/features/sessions/sidebar/session-sidebar-context";
import { isWorkspaceOperator } from "@/features/workspaces/authenticated-context";
import { loadWorkspaceLayoutContext } from "@/features/workspaces/workspace-layout-data";
import { isDictationConfigured } from "@/lib/dictation/server";

type WorkspaceAppLayoutProps = {
  children: ReactNode;
  params: Promise<{
    workspaceSlug: string;
  }>;
};

export default async function WorkspaceAppLayout({ children, params }: WorkspaceAppLayoutProps) {
  const { workspaceSlug } = await params;
  const [
    { currentMember, onboarding, user, viewerAvatarUrl, workspace, workspaceAvatarUrl },
    factories,
    workspaceOptions,
  ] = await Promise.all([
    loadWorkspaceLayoutContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug),
    loadWorkspaceSwitcherOptions(workspaceSlug),
  ]);
  return (
    <InboxPendingProvider memberId={currentMember.id} workspaceId={workspace.id}>
      <BotUnreadProvider
        memberId={currentMember.id}
        workspaceId={workspace.id}
        workspaceSlug={workspace.slug}
      >
        <SessionSidebarProvider workspaceId={workspace.id} workspaceSlug={workspace.slug}>
          <DictationAvailabilityProvider
            enabled={isDictationConfigured()}
            workspaceId={workspace.id}
          >
            <AppShell
              canManageFactoryDefinition={isWorkspaceOperator(currentMember)}
              factories={activeFactoryOptions(factories)}
              onboarding={onboarding}
              viewerAvatarUrl={viewerAvatarUrl}
              viewerEmail={user.email ?? null}
              viewerId={user.id}
              workspace={workspace}
              workspaceAvatarUrl={workspaceAvatarUrl}
              workspaceOptions={workspaceOptions}
            >
              {children}
            </AppShell>
          </DictationAvailabilityProvider>
        </SessionSidebarProvider>
      </BotUnreadProvider>
      <InboxFaviconBadge />
    </InboxPendingProvider>
  );
}
