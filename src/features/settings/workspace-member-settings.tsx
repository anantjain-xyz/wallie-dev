import { Suspense, type ReactNode } from "react";

import type {
  SettingsInitialData,
  SettingsPageData,
  SettingsWorkspaceProfile,
  WorkspaceInvitationsSnapshot,
} from "@/features/settings/data";
import {
  WorkspaceInvitationsIsland,
  WorkspaceMembersIsland,
  WorkspaceProfileIsland,
} from "@/features/settings/islands/workspace-islands";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { WorkspaceSettingsLoadError } from "@/features/settings/workspace-settings-load-error";

async function WorkspaceSettingsRead<T>({
  data,
  error,
  render,
}: {
  data: Promise<T>;
  error: ReactNode;
  render: (value: T) => ReactNode;
}) {
  let value: T;
  try {
    value = await data;
  } catch {
    return error;
  }
  return render(value);
}

function WorkspaceSettingsLoading({ label }: { label: string }) {
  return (
    <p aria-busy="true" className="ui-sheet px-4 py-3 type-body text-muted" role="status">
      Loading {label}…
    </p>
  );
}

export function WorkspaceMemberSettings({
  initialData,
  invitations,
  members,
}: {
  initialData: SettingsInitialData;
  invitations: Promise<WorkspaceInvitationsSnapshot>;
  members: Promise<SettingsPageData["workspaceMembers"]>;
}) {
  const { canManage, currentMember, workspace } = initialData;
  return (
    <Section anchorId="members" title="Members">
      <div className="space-y-6">
        <div className="space-y-3">
          <h3 className={settingsSubheadingClass}>Active members</h3>
          <Suspense fallback={<WorkspaceSettingsLoading label="active members" />}>
            <WorkspaceSettingsRead
              data={members}
              error={<WorkspaceSettingsLoadError label="active members" />}
              render={(workspaceMembers) => (
                <WorkspaceMembersIsland
                  canManage={canManage}
                  currentMemberId={currentMember.id}
                  workspaceId={workspace.id}
                  workspaceMembers={workspaceMembers}
                />
              )}
            />
          </Suspense>
        </div>
        {canManage && (
          <Suspense
            fallback={
              <InvitationPlaceholder>
                <WorkspaceSettingsLoading label="invitations" />
              </InvitationPlaceholder>
            }
          >
            <WorkspaceSettingsRead
              data={invitations}
              error={
                <InvitationPlaceholder>
                  <WorkspaceSettingsLoadError label="invitations" />
                </InvitationPlaceholder>
              }
              render={(snapshot) => (
                <WorkspaceInvitationsIsland snapshot={snapshot} workspaceId={workspace.id} />
              )}
            />
          </Suspense>
        )}
      </div>
    </Section>
  );
}

export function WorkspacePersonalProfile({
  profile,
}: {
  profile: Promise<SettingsWorkspaceProfile>;
}) {
  return (
    <Section anchorId="profile" title="Profile">
      <Suspense fallback={<WorkspaceSettingsLoading label="your profile" />}>
        <WorkspaceSettingsRead
          data={profile}
          error={<WorkspaceSettingsLoadError label="your profile" />}
          render={(value) => <WorkspaceProfileIsland initialProfile={value} />}
        />
      </Suspense>
    </Section>
  );
}

function InvitationPlaceholder({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className={settingsSubheadingClass}>Invitations</h3>
      {children}
    </div>
  );
}
