"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  factoryLinearStageRoutingViewSchema,
  type FactoryLinearStageRouting,
  type FactoryLinearStageRoutingView,
} from "@/lib/linear-routing/contracts";

type Draft = { landStageSlug: string; reworkStageSlug: string };

const staleOptions = "The published pipeline changed. Reload routing options before saving again.";

export function stageRoutingUrl(workspaceId: string, factoryId: string) {
  return `/api/workspaces/${workspaceId}/factories/${factoryId}/linear-stage-routing`;
}

async function fetchStageRouting(workspaceId: string, factoryId: string) {
  const response = await fetch(stageRoutingUrl(workspaceId, factoryId), { cache: "no-store" });
  const parsed = factoryLinearStageRoutingViewSchema.safeParse(
    response.ok ? await response.json() : null,
  );
  if (!parsed.success) throw new Error("Linear stage routing is unavailable.");
  return parsed.data;
}

/** Saved targets resolve by stable stage ID first, so a renamed stage keeps its route. */
function draftFromView(view: FactoryLinearStageRoutingView): Draft {
  const slugFor = (id: string | null, slug: string | null) =>
    (id && view.stages.find((stage) => stage.id === id)?.slug) || slug || "";
  return {
    landStageSlug: slugFor(view.routing.landStageId, view.routing.landStageSlug),
    reworkStageSlug: slugFor(view.routing.reworkStageId, view.routing.reworkStageSlug),
  };
}

/**
 * Linear stage routing for one factory: where Rework restarts and which stage
 * lands merged work. Self-contained (loads and saves by `factoryId`); it renders on
 * the factory's Connectors page.
 */
export function FactoryLinearStageRouting({
  factoryId,
  factoryName,
  onDirtyChange,
  workspaceId,
}: {
  factoryId: string;
  factoryName: string;
  /** Reports whether the routing holds unsaved edits, so a page can guard leaving. */
  onDirtyChange?: (dirty: boolean) => void;
  workspaceId: string;
}) {
  const [view, setView] = useState<FactoryLinearStageRoutingView | null>(null);
  const [loads, setLoads] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const showLoaded = useCallback((next: FactoryLinearStageRoutingView) => {
    setView(next);
    setLoads((count) => count + 1);
    setLoadFailed(false);
  }, []);
  const load = useCallback(
    async () => showLoaded(await fetchStageRouting(workspaceId, factoryId)),
    [factoryId, showLoaded, workspaceId],
  );

  useEffect(() => {
    let current = true;
    fetchStageRouting(workspaceId, factoryId).then(
      (next) => {
        if (current) showLoaded(next);
      },
      () => {
        if (current) setLoadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [factoryId, showLoaded, workspaceId]);

  if (loadFailed) {
    return (
      <p className="text-sm text-danger" role="alert">
        Couldn’t load stage routing for {factoryName}. Refresh the page to try again.
      </p>
    );
  }
  if (!view) {
    return (
      <p aria-busy="true" className="text-xs text-muted" role="status">
        Loading stage routing…
      </p>
    );
  }
  return (
    <FactoryLinearStageRoutingControls
      factoryId={factoryId}
      factoryName={factoryName}
      // A load starts a new draft. A save keeps the controls, which show its confirmation.
      key={loads}
      onDirtyChange={onDirtyChange}
      onReload={load}
      onSaved={(routing) => setView((current) => current && { ...current, routing })}
      view={view}
      workspaceId={workspaceId}
    />
  );
}

export function FactoryLinearStageRoutingControls({
  factoryId,
  factoryName,
  onDirtyChange,
  onReload,
  onSaved,
  view,
  workspaceId,
}: {
  factoryId: string;
  factoryName: string;
  onDirtyChange?: (dirty: boolean) => void;
  onReload?: () => Promise<void>;
  onSaved?: (routing: FactoryLinearStageRouting) => void;
  view: FactoryLinearStageRoutingView;
  workspaceId: string;
}) {
  const saved = draftFromView(view);
  const [draft, setDraft] = useState<Draft>(saved);
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [needsReload, setNeedsReload] = useState(false);
  const canManage = view.canManage;

  const options = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of view.stages) counts.set(name, (counts.get(name) ?? 0) + 1);
    return view.stages.map((stage, index) => ({
      label: counts.get(stage.name) === 1 ? stage.name : `${stage.name} · Stage ${index + 1}`,
      value: stage.slug,
    }));
  }, [view.stages]);
  const labels = new Set(options.map(({ value }) => value));
  const invalid =
    view.stages.length === 0 ||
    !labels.has(draft.reworkStageSlug) ||
    (draft.landStageSlug !== "" && !labels.has(draft.landStageSlug));

  const save = useApiAction<{ routing: FactoryLinearStageRouting }>({
    call: () =>
      fetch(stageRoutingUrl(workspaceId, factoryId), {
        body: JSON.stringify({
          expectedFactoryRevisionId: view.revisionId,
          landStageSlug: draft.landStageSlug || null,
          reworkStageSlug: draft.reworkStageSlug,
        }),
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      }),
    errorText: "Couldn’t save stage routing. Check the stages, then try again.",
    safeError: {
      messages: {
        "The published pipeline changed. Reload the routing options before saving.": staleOptions,
        "Route targets must be part of the factory's active pipeline.":
          "Choose stages from this factory's current pipeline before saving.",
        "Factory manager access is required.": "Only factory managers can do this.",
        "Restore this factory before changing its routing.":
          "Restore this factory before changing its routing.",
      },
    },
    onError: (message) => {
      if (message === staleOptions) setNeedsReload(true);
    },
    onSuccess: (payload) => {
      if (!payload.routing) throw new Error("Missing stage routing receipt");
      onSaved?.(payload.routing);
    },
    setFlashMessage: setFeedback,
    successText: `Stage routing saved for ${factoryName}.`,
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const pending = save.isBusy;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-[13px] leading-5 text-muted">
        Applies to sessions in <span className="font-medium text-foreground">{factoryName}</span>.
        Choose where Linear Rework restarts. With manual merge, Wallie pauses at Merging and
        archives the session at Done.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {(
          [
            {
              broken: "This pipeline does not have the saved stage, so Linear Rework does nothing.",
              key: "reworkStageSlug",
              label: "Rework stage",
              optional: false,
            },
            {
              broken:
                "This pipeline does not have the saved stage, so Linear Merging and Done do not start a landing.",
              key: "landStageSlug",
              label: "Stage for automated landing",
              optional: true,
            },
          ] as const
        ).map(({ broken, key, label, optional }) => {
          const value = draft[key];
          const missing = (!optional || value !== "") && !labels.has(value);
          return (
            <div className="space-y-2" key={key}>
              <SelectField
                disabled={!canManage || pending}
                emptyOption={
                  optional ? { label: "Manual merge (no agent stage)", value: "" } : undefined
                }
                label={label}
                onValueChange={(next) => {
                  setFeedback(null);
                  setDraft((current) => ({ ...current, [key]: next }));
                }}
                options={
                  missing
                    ? [{ disabled: true, label: "Saved stage unavailable", value }, ...options]
                    : options
                }
                value={value}
              />
              {missing ? (
                <p className="text-xs leading-5 text-muted">
                  {broken} Choose a stage from this factory’s current pipeline before saving.
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      {view.stages.length === 0 ? (
        <p className="text-xs text-muted" role="status">
          Publish a pipeline with at least one stage in {factoryName} before saving stage routing.
        </p>
      ) : null}
      {canManage ? (
        <div className="flex flex-col items-end gap-2 border-t border-border pt-4">
          {needsReload && onReload ? (
            <Button
              className="ui-button"
              disabled={pending}
              onClick={() => {
                // A successful reload replaces these controls; a failed one still needs the button.
                setFeedback(null);
                void onReload().catch(() =>
                  setFeedback({
                    kind: "error",
                    text: "Couldn’t reload routing options. Try again.",
                  }),
                );
              }}
              type="button"
            >
              Reload routing options
            </Button>
          ) : null}
          <Button
            className="ui-button-primary"
            disabled={pending || invalid || needsReload || !dirty}
            onClick={() => {
              setFeedback(null);
              void save.run();
            }}
            type="button"
          >
            <ActionButtonLabel idle="Save stage routing" pending={pending} pendingLabel="Saving…" />
          </Button>
          <InlineActionMessage className="w-full" message={feedback} />
        </div>
      ) : (
        <p className="text-xs text-muted">
          A factory manager can change this factory’s stage routing.
        </p>
      )}
    </div>
  );
}
