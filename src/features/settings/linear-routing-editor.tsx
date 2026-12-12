"use client";

import { useEffect, useId, useMemo, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { SelectField } from "@/components/ui/select";
import type { PipelineStage } from "@/features/sessions/types";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, settingsMinorHeadingClass } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  LINEAR_ROUTE_KEYS,
  LINEAR_ROUTE_LABELS,
  type LinearRouteKey,
  type LinearRoutingConfig,
} from "@/lib/linear-routing/contracts";

type LinearRoutingEditorProps = {
  canManage: boolean;
  /**
   * Settings: save only the workspace status mappings. Stage routing is per
   * factory there (`FactoryLinearStageRouting`). Onboarding leaves this off and
   * saves the mappings with the default factory's stage routing.
   */
  statusMappingsOnly?: boolean;
  factoryRevisionId?: string | null;
  onDraftStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
  onReloadOptions?: () => Promise<boolean | void>;
  onSaved?: (routing: LinearRoutingConfig) => Promise<void> | void;
  routing: LinearRoutingConfig;
  stages: Pick<PipelineStage, "id" | "name" | "slug">[];
  workspaceId: string;
};

type LinearRoutingResponse = {
  routing?: LinearRoutingConfig;
  statusMappings?: LinearRoutingConfig["statusMappings"];
};

type LinearRoutingDraft = {
  landStageSlug: string;
  reworkStageSlug: string;
  statusMappings: Record<LinearRouteKey, string>;
};

const LINEAR_ROUTE_ACTIONS: Record<
  Exclude<LinearRouteKey, "done" | "merging" | "rework">,
  string
> = {
  backlog: "Ignore",
  canceled: "Cancel and archive session",
  in_progress: "Continue current stage",
  in_review: "Pause for review",
  todo: "Start current stage",
};

export function joinStatuses(values: readonly string[]): string {
  return values.join(", ");
}

export function splitStatuses(value: string): string[] {
  const statuses = value
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  return statuses;
}

const noRoutingStages = "Publish a pipeline with at least one stage before saving Linear routing.";
const staleRoutingOptions =
  "The published pipeline changed. Reload routing options before saving again.";

export function validateLinearRoutingDraftStages(
  draft: Pick<LinearRoutingDraft, "landStageSlug" | "reworkStageSlug">,
  stageOptions: readonly string[],
) {
  if (stageOptions.length === 0) {
    return noRoutingStages;
  }

  const available = new Set(stageOptions);
  const requiredRoutes = [
    ["Rework stage", draft.reworkStageSlug],
    ...(draft.landStageSlug
      ? ([["Stage for automated landing", draft.landStageSlug]] as const)
      : []),
  ] as const;

  for (const [label, slug] of requiredRoutes) {
    if (!available.has(slug)) {
      return `${label} must match a current default pipeline stage.`;
    }
  }

  return null;
}

function routingDraftFromConfig(routing: LinearRoutingConfig): LinearRoutingDraft {
  return {
    landStageSlug: routing.landStageSlug ?? "",
    reworkStageSlug: routing.reworkStageSlug,
    statusMappings: Object.fromEntries(
      LINEAR_ROUTE_KEYS.map((key) => [key, joinStatuses(routing.statusMappings[key])]),
    ) as LinearRoutingDraft["statusMappings"],
  };
}

function buildRoutingPayload(draft: LinearRoutingDraft) {
  return {
    landStageSlug: draft.landStageSlug || null,
    reworkStageSlug: draft.reworkStageSlug,
    statusMappings: Object.fromEntries(
      LINEAR_ROUTE_KEYS.map((key) => [key, splitStatuses(draft.statusMappings[key])]),
    ),
  };
}

/** Rework and landing targets differ per factory, so workspace mappings name the rule. */
const FACTORY_ROUTE_ACTIONS: Record<"done" | "merging" | "rework", string> = {
  done: "Factory landing stage, or archive session",
  merging: "Factory landing stage, or pause for manual merge",
  rework: "Restart at the factory's rework stage",
};

function actionLabelForRoute(
  key: LinearRouteKey,
  draft: LinearRoutingDraft,
  stageLabels: ReadonlyMap<string, string>,
  statusMappingsOnly = false,
) {
  if (statusMappingsOnly && (key === "done" || key === "merging" || key === "rework")) {
    return FACTORY_ROUTE_ACTIONS[key];
  }
  const land = stageLabels.get(draft.landStageSlug);
  const rework = stageLabels.get(draft.reworkStageSlug);
  const landAction = land ? `Route to ${land}` : "Landing stage unavailable";
  switch (key) {
    case "merging":
      return draft.landStageSlug ? landAction : "Pause for manual merge";
    case "done":
      return draft.landStageSlug ? landAction : "Archive session";
    case "rework":
      return rework ? `Restart at ${rework}` : "Rework stage unavailable";
    default:
      return LINEAR_ROUTE_ACTIONS[key];
  }
}

/** Workspace-level Linear status mappings (Settings). */
export function LinearStatusMappingsEditor(
  props: Omit<
    LinearRoutingEditorProps,
    "factoryRevisionId" | "onReloadOptions" | "stages" | "statusMappingsOnly"
  >,
) {
  return <LinearRoutingControls {...props} stages={[]} statusMappingsOnly />;
}

export function LinearRoutingControls({
  canManage,
  factoryRevisionId,
  onDraftStateChange,
  onReloadOptions,
  onSaved,
  routing,
  stages,
  statusMappingsOnly = false,
  workspaceId,
}: LinearRoutingEditorProps) {
  const [edits, setEdits] = useState<{
    draft: LinearRoutingDraft;
    factoryRevisionId: string | null | undefined;
  } | null>(null);
  const draft = edits?.draft ?? routingDraftFromConfig(routing);
  const pipelineChanged = edits !== null && edits.factoryRevisionId !== factoryRevisionId;
  const [feedbackMessage, setFeedbackMessage] = useState<FlashMessage | null>(null);
  const [needsReload, setNeedsReload] = useState(false);
  const [reloading, setReloading] = useState(false);
  const fieldId = useId();

  const stageOptions = useMemo(() => stages.map((stage) => stage.slug), [stages]);
  const stageSelectOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of stages) counts.set(name, (counts.get(name) ?? 0) + 1);
    return stages.map((stage, index) => ({
      label: counts.get(stage.name) === 1 ? stage.name : `${stage.name} · Stage ${index + 1}`,
      value: stage.slug,
    }));
  }, [stages]);
  const stageLabels = new Map(stageSelectOptions.map(({ label, value }) => [value, label]));
  const stageError = statusMappingsOnly
    ? null
    : validateLinearRoutingDraftStages(draft, stageOptions);

  const saveRouting = useApiAction<LinearRoutingResponse>({
    call: () => {
      return fetch(`/api/workspaces/${workspaceId}/linear-routing`, {
        body: JSON.stringify(
          statusMappingsOnly
            ? { statusMappings: buildRoutingPayload(draft).statusMappings }
            : {
                ...buildRoutingPayload(draft),
                expectedFactoryRevisionId: edits ? edits.factoryRevisionId : factoryRevisionId,
              },
        ),
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      });
    },
    errorText: "Couldn’t save Linear routing. Check the status names and stages, then try again.",
    safeError: {
      messages: {
        "The published pipeline changed. Reload the routing options before saving.":
          staleRoutingOptions,
        "Route targets must be part of the active pipeline.":
          "Choose stages from the current pipeline before saving.",
        "Active workspace manager access is required.":
          "Only workspace owners and admins can do this.",
      },
    },
    onError: (message) => {
      if (message === staleRoutingOptions) setNeedsReload(true);
    },
    onSuccess: async (payload) => {
      const saved = statusMappingsOnly
        ? payload.statusMappings && { ...routing, statusMappings: payload.statusMappings }
        : payload.routing;
      if (!saved) throw new Error("Missing Linear routing receipt");
      setEdits(null);
      await onSaved?.(saved);
    },
    setFlashMessage: setFeedbackMessage,
    successText: statusMappingsOnly ? "Status mappings saved." : "Linear routing saved.",
  });
  const dirty =
    edits !== null && JSON.stringify(draft) !== JSON.stringify(routingDraftFromConfig(routing));
  const pending = saveRouting.isBusy || reloading;
  useEffect(() => {
    onDraftStateChange?.({ dirty, pending });
  }, [dirty, onDraftStateChange, pending]);

  function updateDraft(updater: (current: LinearRoutingDraft) => LinearRoutingDraft) {
    setFeedbackMessage(null);
    setEdits((current) => ({
      draft: updater(current?.draft ?? draft),
      factoryRevisionId: current ? current.factoryRevisionId : factoryRevisionId,
    }));
  }

  function updateStatus(key: LinearRouteKey, value: string) {
    updateDraft((current) => ({
      ...current,
      statusMappings: { ...current.statusMappings, [key]: value },
    }));
  }

  function handleSaveRouting() {
    setFeedbackMessage(null);
    void saveRouting.run();
  }

  async function reloadOptions() {
    if (!onReloadOptions || reloading) return;
    setReloading(true);
    try {
      if ((await onReloadOptions()) === false) throw new Error("Routing reload failed");
      setNeedsReload(false);
      setFeedbackMessage(null);
    } catch {
      setFeedbackMessage({ kind: "error", text: "Couldn’t reload routing options. Try again." });
    } finally {
      setReloading(false);
    }
  }

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="max-w-2xl space-y-1">
          <h4 className={settingsMinorHeadingClass}>Status mappings</h4>
          <p className="text-[13px] leading-5 text-muted">
            Enter the Linear status names that trigger each Wallie action. Separate names with
            commas.
          </p>
        </div>

        <div className="space-y-2">
          <div className="type-secondary hidden grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)] gap-x-12 px-3 font-semibold text-muted md:grid">
            <span>Linear status names</span>
            <span>Wallie action</span>
          </div>

          <div className="divide-y divide-border rounded-content border border-border bg-sheet">
            {LINEAR_ROUTE_KEYS.map((key) => (
              <div
                className="grid gap-2 px-3 py-2 md:grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)] md:items-center md:gap-x-12"
                key={key}
              >
                <label className="grid min-w-0 items-center gap-1.5 xl:grid-cols-[minmax(5rem,1fr)_minmax(0,2fr)]">
                  <span className="block text-[13px] font-medium text-foreground">
                    {LINEAR_ROUTE_LABELS[key]}
                  </span>
                  <input
                    aria-label={`${LINEAR_ROUTE_LABELS[key]} Linear status names`}
                    className="ui-input"
                    disabled={!canManage || pending}
                    onChange={(event) => updateStatus(key, event.target.value)}
                    value={draft.statusMappings[key]}
                  />
                </label>

                <div className="min-w-0 md:relative">
                  <div className="flex items-center gap-2 text-xs font-medium text-muted md:hidden">
                    <span>Wallie action</span>
                    <span aria-hidden="true" className="text-[13px] font-medium normal-case">
                      →
                    </span>
                  </div>
                  <span
                    aria-hidden="true"
                    className="hidden text-[15px] font-medium text-muted md:absolute md:-left-8 md:top-1/2 md:block md:-translate-y-1/2"
                  >
                    →
                  </span>
                  <p className="text-sm font-medium text-foreground">
                    {actionLabelForRoute(key, draft, stageLabels, statusMappingsOnly)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {statusMappingsOnly ? null : (
        <section className="space-y-4 border-t border-border pt-6">
          <div className="max-w-2xl space-y-1">
            <h4 className={settingsMinorHeadingClass}>Stage routing</h4>
            <p className="text-[13px] leading-5 text-muted">
              Choose where rework goes in the default factory. With manual merge, Wallie pauses at
              Merging and archives the session at Done.
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {(
              [
                { key: "reworkStageSlug", label: "Rework stage", optional: false },
                { key: "landStageSlug", label: "Stage for automated landing", optional: true },
              ] as const
            ).map(({ key, label, optional }) => {
              const value = draft[key];
              const missing = (!optional || value !== "") && !stageLabels.has(value);
              const hintId = `${fieldId}-${key}-hint`;
              return (
                <div className="space-y-2" key={key}>
                  <SelectField
                    aria-describedby={missing ? hintId : undefined}
                    disabled={!canManage || pending}
                    emptyOption={
                      optional ? { label: "Manual merge (no agent stage)", value: "" } : undefined
                    }
                    label={label}
                    onValueChange={(next) =>
                      updateDraft((current) => ({ ...current, [key]: next }))
                    }
                    options={
                      missing
                        ? [
                            { disabled: true, label: "Saved stage unavailable", value },
                            ...stageSelectOptions,
                          ]
                        : stageSelectOptions
                    }
                    value={value}
                  />
                  {missing ? (
                    <p className="text-xs leading-5 text-muted" id={hintId}>
                      Choose a stage from the current pipeline before saving.
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {stages.length === 0 && !statusMappingsOnly ? (
        <p className="text-xs text-muted" role="status">
          {factoryRevisionId === undefined
            ? "Save a default pipeline with at least one stage before saving Linear routing."
            : noRoutingStages}
        </p>
      ) : null}
      {canManage || (needsReload && onReloadOptions) ? (
        <div className="flex flex-col items-end gap-2 border-t border-border pt-4">
          {needsReload && onReloadOptions ? (
            <button
              className="ui-button"
              disabled={pending}
              onClick={() => void reloadOptions()}
              type="button"
            >
              <ActionButtonLabel
                idle="Reload routing options"
                pending={reloading}
                pendingLabel="Loading…"
              />
            </button>
          ) : null}
          {pipelineChanged ? (
            <button
              className="ui-button"
              onClick={() => {
                setEdits(null);
                setFeedbackMessage(null);
              }}
              type="button"
            >
              Discard routing edits
            </button>
          ) : null}
          <button
            className="ui-button-primary"
            disabled={
              !canManage || pending || Boolean(stageError) || pipelineChanged || needsReload
            }
            onClick={handleSaveRouting}
            type="button"
          >
            <ActionButtonLabel
              idle={statusMappingsOnly ? "Save status mappings" : "Save routing"}
              pending={saveRouting.isBusy}
              pendingLabel="Saving…"
            />
          </button>
          <InlineActionMessage className="w-full" message={feedbackMessage} />
        </div>
      ) : null}
    </div>
  );
}
