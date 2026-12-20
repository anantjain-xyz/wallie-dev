import { Suspense, type ReactNode } from "react";

import type { SettingsWorkspaceProfile } from "@/features/settings/data";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { OmitSettingsOutline } from "@/features/settings/settings-outline";
import {
  categorySectionsClass,
  SettingsSectionError,
  SettingsSectionFallback,
} from "@/features/settings/settings-shared-sections";
import { WorkspacePersonalProfile } from "@/features/settings/workspace-member-settings";

export { SettingsSectionError, SettingsSectionFallback };

type SettingsSectionsProps = {
  archivedBots?: ReactNode;
  leaveWorkspace?: ReactNode;
  personalConnections?: ReactNode;
  personalProviderAccess?: ReactNode;
  personalSlack?: ReactNode;
  workspaceProfile?: Promise<SettingsWorkspaceProfile>;
};

/**
 * The Settings sections: the viewer's profile, provider access, archived bots, Slack account,
 * connected apps, and leaving the workspace. The route renders the frame around them from its layout, outside the loading boundary.
 */
export function SettingsSections(props: SettingsSectionsProps) {
  const omitted = [
    ...(props.workspaceProfile ? [] : ["profile"]),
    ...(props.personalProviderAccess ? [] : ["provider-access"]),
    ...(props.archivedBots ? [] : ["archived-bots"]),
    ...(props.personalSlack ? [] : ["slack-account"]),
    ...(props.personalConnections ? [] : ["connected-clients"]),
    ...(props.leaveWorkspace ? [] : ["leave-workspace"]),
  ];
  return (
    <div className={categorySectionsClass}>
      <OmitSettingsOutline ids={omitted} />
      {props.workspaceProfile ? (
        <WorkspacePersonalProfile profile={props.workspaceProfile} />
      ) : null}
      {props.personalProviderAccess ? (
        <Suspense
          fallback={
            <SettingsSectionFallback anchors={["provider-access"]} label="provider access" />
          }
        >
          {props.personalProviderAccess}
        </Suspense>
      ) : null}
      {props.archivedBots}
      {props.personalSlack ? (
        <Suspense
          fallback={<SettingsSectionFallback anchors={["slack-account"]} label="Slack account" />}
        >
          {props.personalSlack}
        </Suspense>
      ) : null}
      {props.personalConnections ? (
        <Suspense
          fallback={
            <SettingsSectionFallback anchors={["connected-clients"]} label="connected clients" />
          }
        >
          {props.personalConnections}
        </Suspense>
      ) : null}
      {props.leaveWorkspace}
    </div>
  );
}

/** The whole Settings page, frame included, for renders outside the route (fixtures). */
export function SettingsServerShell({
  canManage,
  isOwner,
  workspaceId,
  workspaceSlug,
  ...props
}: SettingsSectionsProps & {
  canManage: boolean;
  isOwner?: boolean;
  workspaceId: string;
  workspaceSlug: string;
}) {
  return (
    <SettingsFrame
      canManage={canManage}
      isOwner={isOwner}
      workspaceId={workspaceId}
      workspaceSlug={workspaceSlug}
    >
      <SettingsSections {...props} />
    </SettingsFrame>
  );
}
