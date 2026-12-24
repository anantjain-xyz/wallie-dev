import "server-only";

import Link from "next/link";

import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { ConnectionEvidence, connectionViewLink } from "@/features/settings/connection-evidence";
import { DisconnectPersonalClient } from "@/features/settings/personal-oauth-actions";
import {
  loadPersonalOAuthConnections,
  type PersonalOAuthGrant,
} from "@/features/settings/personal-oauth-data";
import { WorkspaceSettingsLoadError } from "@/features/settings/workspace-settings-load-error";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";
import { factoryCommandLabels } from "@/lib/factory-machine-tokens/contracts";
import { personalSettingsPath } from "@/lib/routes";

const formatter = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});

function timeLabel(value: string) {
  return `${formatter.format(new Date(value))} UTC`;
}

function scopeLabels(scopes: PersonalOAuthGrant["scopes"]) {
  return scopes.map((scope) => factoryCommandLabels[scope]).join(", ");
}

function ConnectionMetadata({
  grant,
  permissionsId,
  showConnectedAt = false,
}: {
  grant: PersonalOAuthGrant;
  permissionsId?: string;
  showConnectedAt?: boolean;
}) {
  return (
    <span className="type-secondary block space-y-1 text-muted [overflow-wrap:anywhere]">
      <span className="block space-y-1" id={permissionsId}>
        {grant.factories.length ? (
          grant.factories.map((factory) => (
            <span className="block" key={factory.id}>
              <span className="font-medium text-foreground">{factory.name}</span> ·{" "}
              {scopeLabels(factory.scopes)}
            </span>
          ))
        ) : (
          <span className="block">
            Factory details unavailable · Approved permissions: {scopeLabels(grant.scopes)}
          </span>
        )}
      </span>
      {showConnectedAt ? (
        <span className="block">
          Connected <time dateTime={grant.connectedAt}>{timeLabel(grant.connectedAt)}</time>
        </span>
      ) : null}
    </span>
  );
}

export async function PersonalOAuthConnections({
  afterOAuthGrant,
  history = false,
  workspaceSlug,
}: {
  afterOAuthGrant?: string;
  history?: boolean;
  workspaceSlug: string;
}) {
  const { currentMember, supabase, workspace } =
    await loadAuthenticatedWorkspaceContext(workspaceSlug);
  if (!currentMember.is_active || currentMember.kind !== "human") return null;
  let data: Awaited<ReturnType<typeof loadPersonalOAuthConnections>>;
  try {
    data = await loadPersonalOAuthConnections({
      afterGrantId: afterOAuthGrant,
      history,
      memberId: currentMember.id,
      supabase,
      workspaceId: workspace.id,
    });
  } catch {
    return (
      <Section anchorId="connected-clients" title="My connected apps">
        <WorkspaceSettingsLoadError label="your connected apps" />
      </Section>
    );
  }

  const pageHref = (showHistory: boolean, after?: string) =>
    personalSettingsPath(workspace.slug, "connected-apps", {
      oauthView: showHistory ? "history" : undefined,
      afterOAuthGrant: after,
    });
  return (
    <Section
      anchorId="connected-clients"
      tagline={`Apps you’ve authorized to act for you in ${workspace.name}.`}
      title="My connected apps"
    >
      <nav
        aria-label="Connected app views"
        className="mb-4 flex flex-wrap gap-x-3 border-b border-border"
      >
        <Link
          aria-current={!history ? "page" : undefined}
          className={connectionViewLink}
          href={pageHref(false)}
        >
          Active connections
        </Link>
        <Link
          aria-current={history ? "page" : undefined}
          className={connectionViewLink}
          href={pageHref(true)}
        >
          Connection history
        </Link>
      </nav>
      {data.grants.length ? (
        <ul className="ui-sheet divide-y divide-border">
          {data.grants.map((grant) => (
            <li className="space-y-3 p-4 sm:p-5" key={grant.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className={`min-w-0 [overflow-wrap:anywhere] ${settingsSubheadingClass}`}>
                      {grant.clientName}
                    </h3>
                    <ConnectionEvidence
                      label={grant.status}
                      state={
                        grant.status === "Active"
                          ? "linked"
                          : grant.status === "Expired"
                            ? "attention"
                            : "neutral"
                      }
                    />
                  </div>
                  <span className="block w-fit max-w-[64ch] border-l-2 border-border-strong bg-control-hover px-2.5 py-1.5">
                    <ConnectionMetadata
                      grant={grant}
                      permissionsId={`connection-permissions-${grant.id}`}
                    />
                  </span>
                </div>
                {grant.status === "Active" ? (
                  <DisconnectPersonalClient
                    describedBy={`connection-permissions-${grant.id}`}
                    grantId={grant.id}
                    identity={`${grant.clientName}, connected ${timeLabel(grant.connectedAt)}`}
                    metadata={<ConnectionMetadata grant={grant} showConnectedAt />}
                    name={grant.clientName}
                    workspaceId={workspace.id}
                  />
                ) : null}
              </div>
              <div className="type-secondary flex flex-wrap gap-x-4 gap-y-1 text-muted tabular-nums">
                <p>
                  Connected <time dateTime={grant.connectedAt}>{timeLabel(grant.connectedAt)}</time>
                </p>
                <p>
                  {grant.status === "Expired"
                    ? "Expired on"
                    : grant.status === "Disconnected"
                      ? "Original expiry"
                      : "Expires"}{" "}
                  <time dateTime={grant.expiresAt}>{timeLabel(grant.expiresAt)}</time>
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          density="compact"
          description={
            afterOAuthGrant
              ? "You’ve reached the end of your connected apps."
              : history
                ? "Apps you disconnect, or whose access expires, appear here."
                : "When you approve an app’s sign-in request, it appears here."
          }
          illustration={afterOAuthGrant ? "page-end" : "shield-idle"}
          title={
            afterOAuthGrant
              ? "No connections on this page"
              : history
                ? "No past connections"
                : "No active connections"
          }
        />
      )}
      {(afterOAuthGrant || data.next) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {afterOAuthGrant && (
            <ButtonLink className="ui-button" href={pageHref(history)}>
              First page
            </ButtonLink>
          )}
          {data.next && (
            <ButtonLink className="ui-button" href={pageHref(history, data.next)}>
              Next page
            </ButtonLink>
          )}
        </div>
      )}
    </Section>
  );
}
