"use client";

import type { Dispatch, ReactNode, SetStateAction } from "react";

import { LinearKeyControls } from "@/features/settings/linear-key-controls";
import { LinearStatusMappingsEditor } from "@/features/settings/linear-routing-editor";
import { upsertSecretPreview } from "@/features/settings/secret-previews";
import type { SettingsPageData } from "@/features/settings/data";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";

type LinearConfigurationSectionProps = {
  canManage: boolean;
  isLoadingSecrets: boolean;
  linearSecret: WorkspaceSecretPreview | null;
  onRoutingSaved?: (routing: SettingsPageData["linearRouting"]) => void;
  routing: SettingsPageData["linearRouting"];
  setSecrets: Dispatch<SetStateAction<WorkspaceSecretPreview[]>>;
  /** Per-factory stage routing (rendered with its own factory picker). */
  stageRouting?: ReactNode;
  workspaceId: string;
};

export function LinearConfigurationSection({
  canManage,
  isLoadingSecrets,
  linearSecret,
  onRoutingSaved,
  routing,
  setSecrets,
  stageRouting,
  workspaceId,
}: LinearConfigurationSectionProps) {
  return (
    <Section
      anchorId="linear"
      disclosure={{ summary: linearSecret ? "API key saved" : "No API key saved" }}
      tagline={
        <>
          Workspace key and status mappings, plus stage routing for each factory. For
          factory-specific rules, use{" "}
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
            <h3 className={settingsSubheadingClass}>Linear API key</h3>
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
            <h3 className={settingsSubheadingClass}>Linear routing</h3>
            <p className="mt-1 text-xs leading-5 text-muted">
              Status mappings apply to every factory in this workspace.
            </p>
          </div>
          <LinearStatusMappingsEditor
            canManage={canManage}
            onSaved={onRoutingSaved}
            routing={routing}
            workspaceId={workspaceId}
          />
        </div>

        {stageRouting ? (
          <div className="space-y-4 border-t border-border pt-6" id="linear-stage-routing">
            <div className="min-w-0">
              <h3 className={settingsSubheadingClass}>Stage routing</h3>
              <p className="mt-1 text-xs leading-5 text-muted">
                Each factory has its own rework and landing stages. Changes apply only to the
                selected factory.
              </p>
            </div>
            {stageRouting}
          </div>
        ) : null}
      </div>
    </Section>
  );
}
