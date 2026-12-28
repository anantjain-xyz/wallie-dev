"use client";

import Link from "next/link";
import type { Dispatch, SetStateAction } from "react";

import { LinearKeyControls } from "@/features/settings/linear-key-controls";
import { LinearReconnectNotice } from "@/features/settings/linear-reconnect-notice";
import { LinearStatusMappingsEditor } from "@/features/settings/linear-routing-editor";
import { upsertSecretPreview } from "@/features/settings/secret-previews";
import type { SettingsPageData } from "@/features/settings/data";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";

type LinearConfigurationSectionProps = {
  canManage: boolean;
  /** Factory → Connectors, passed while the Linear connector must be reconnected there. */
  connectorsHref?: string;
  linearSecret: WorkspaceSecretPreview | null;
  observedStatuses?: SettingsPageData["linearStatuses"];
  onRoutingSaved?: (routing: SettingsPageData["linearRouting"]) => void;
  routing: SettingsPageData["linearRouting"];
  setSecrets: Dispatch<SetStateAction<WorkspaceSecretPreview[]>>;
  /** Where each factory's Linear stage routing is edited (Factory → Connectors). */
  stageRoutingHref?: string;
  workspaceId: string;
};

export function LinearConfigurationSection({
  canManage,
  connectorsHref,
  linearSecret,
  observedStatuses,
  onRoutingSaved,
  routing,
  setSecrets,
  stageRoutingHref,
  workspaceId,
}: LinearConfigurationSectionProps) {
  return (
    <Section
      anchorId="linear"
      disclosure={{
        attention: connectorsHref ? "Reconnect needed" : undefined,
        summary: linearSecret ? "API key saved" : "No API key saved",
      }}
      tagline={
        <>
          Workspace key and status mappings, plus stage routing for each factory. For
          factory-specific rules, use{" "}
          {stageRoutingHref ? (
            <Link className="underline" href={stageRoutingHref}>
              Factory connectors
            </Link>
          ) : (
            "Factory connectors"
          )}
          .
        </>
      }
      title="Linear"
    >
      <div className="space-y-4">
        <div className="ui-sheet space-y-4 p-4">
          <div className="min-w-0">
            <h3 className={settingsSubheadingClass}>Linear API key</h3>
            <p className="mt-1 text-xs leading-5 text-muted">
              Used for reading issues referenced in sessions and syncing status updates.
            </p>
          </div>
          {connectorsHref ? <LinearReconnectNotice connectorsHref={connectorsHref} /> : null}
          <LinearKeyControls
            canManage={canManage}
            linearSecret={linearSecret}
            onSecretDeleted={(deletedKey) =>
              setSecrets((current) => current.filter((secret) => secret.key !== deletedKey))
            }
            onSecretSaved={(secret) =>
              setSecrets((current) => upsertSecretPreview(current, secret))
            }
            workspaceId={workspaceId}
          />
        </div>

        <div className="ui-sheet space-y-4 p-4">
          <div className="min-w-0">
            <h3 className={settingsSubheadingClass}>Linear routing</h3>
            <p className="mt-1 text-xs leading-5 text-muted">
              Status mappings apply to every factory in this workspace.
            </p>
          </div>
          <LinearStatusMappingsEditor
            canManage={canManage}
            observedStatuses={observedStatuses}
            onSaved={onRoutingSaved}
            routing={routing}
            workspaceId={workspaceId}
          />
        </div>

        {stageRoutingHref ? (
          <p className="text-xs leading-5 text-muted">
            Each factory has its own rework and landing stages, set in{" "}
            <Link
              className="text-accent underline underline-offset-4"
              href={stageRoutingHref}
              prefetch={false}
            >
              Factory → Connectors
            </Link>
            .
          </p>
        ) : null}
      </div>
    </Section>
  );
}
