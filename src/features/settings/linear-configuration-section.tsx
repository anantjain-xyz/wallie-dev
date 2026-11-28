"use client";

import type { Dispatch, SetStateAction } from "react";

import { Status } from "@/components/ui/status";
import type { PipelineStage } from "@/features/sessions/types";
import { LinearKeyControls } from "@/features/settings/linear-key-controls";
import { LinearRoutingEditor } from "@/features/settings/linear-routing-editor";
import { upsertSecretPreview } from "@/features/settings/secret-previews";
import type { SettingsPageData } from "@/features/settings/data";
import { Section } from "@/features/settings/settings-ui";
import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";

type LinearConfigurationSectionProps = {
  canManage: boolean;
  factoryRevisionId?: string | null;
  loadingStages?: boolean;
  isLoadingSecrets: boolean;
  linearSecret: WorkspaceSecretPreview | null;
  onReloadOptions?: () => Promise<boolean | void>;
  onRoutingSaved?: (routing: SettingsPageData["linearRouting"]) => void;
  routing: SettingsPageData["linearRouting"];
  setSecrets: Dispatch<SetStateAction<WorkspaceSecretPreview[]>>;
  stages: Pick<PipelineStage, "id" | "name" | "slug">[];
  workspaceId: string;
};

export function LinearConfigurationSection({
  canManage,
  factoryRevisionId,
  loadingStages,
  isLoadingSecrets,
  linearSecret,
  onReloadOptions,
  onRoutingSaved,
  routing,
  setSecrets,
  stages,
  workspaceId,
}: LinearConfigurationSectionProps) {
  const statusBadge = linearSecret ? (
    <Status label="Key saved" value="not_started" />
  ) : (
    <Status label="No key saved" value="not_started" />
  );

  return (
    <Section
      anchorId="linear"
      heading="h3"
      statusBadge={canManage ? statusBadge : null}
      tagline={
        <>
          Workspace key and session routing. For factory-specific rules, use{" "}
          <a className="underline" href="#connector-resources">
            Factory connectors
          </a>
          .
        </>
      }
      title="Linear"
    >
      <div className="space-y-8">
        <div className="space-y-4">
          <div className="min-w-0">
            <h4 className="text-[14px] font-semibold text-foreground">Linear API key</h4>
            <p className="mt-1 text-xs leading-5 text-muted">
              Used for reading issues referenced in sessions and syncing status updates.
            </p>
          </div>
          <LinearKeyControls
            allowReplace
            canManage={canManage}
            isLoadingSecrets={isLoadingSecrets}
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

        <div className="space-y-4 border-t border-border pt-6">
          <div className="min-w-0">
            <h4 className="text-[14px] font-semibold text-foreground">Linear routing</h4>
          </div>
          <LinearRoutingEditor
            canManage={canManage && !loadingStages}
            factoryRevisionId={factoryRevisionId}
            onReloadOptions={onReloadOptions}
            onSaved={onRoutingSaved}
            routing={routing}
            stages={stages}
            workspaceId={workspaceId}
          />
        </div>
      </div>
    </Section>
  );
}
