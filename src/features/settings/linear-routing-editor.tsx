"use client";

import { useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, settingsMinorHeadingClass } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  classifyLinearStatus,
  LINEAR_ROUTE_KEYS,
  LINEAR_ROUTE_LABELS,
  linearStatusRoutingName,
  type LinearRouteKey,
  type LinearRoutingConfig,
  type ObservedLinearStatus,
} from "@/lib/linear-routing/contracts";

/**
 * Workspace-level Linear status mappings (Workspace → Integrations). Stage routing is per factory
 * (`FactoryLinearStageRouting`, in Factory → Connectors).
 */
type LinearStatusMappingsEditorProps = {
  canManage: boolean;
  observedStatuses?: ObservedLinearStatus[];
  onSaved?: (routing: LinearRoutingConfig) => Promise<void> | void;
  routing: LinearRoutingConfig;
  workspaceId: string;
};

type LinearStatusMappingsResponse = {
  statusMappings?: LinearRoutingConfig["statusMappings"];
};

type LinearStatusMappingsDraft = Record<LinearRouteKey, string>;

/** Rework and landing targets differ per factory, so workspace mappings name the rule. */
const LINEAR_ROUTE_ACTIONS: Record<LinearRouteKey, string> = {
  backlog: "Ignore",
  canceled: "Cancel and archive session",
  done: "Factory landing stage, or archive session",
  in_progress: "Continue current stage",
  in_review: "Pause for review",
  merging: "Factory landing stage, or pause for manual merge",
  rework: "Restart at the factory's rework stage",
  todo: "Start current stage",
};

export function splitStatuses(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function draftFromConfig(routing: LinearRoutingConfig): LinearStatusMappingsDraft {
  return Object.fromEntries(
    LINEAR_ROUTE_KEYS.map((key) => [key, routing.statusMappings[key].join(", ")]),
  ) as LinearStatusMappingsDraft;
}

/** The statuses on linked issues whose names the saved mappings do not cover. */
function UncoveredStatuses({
  routing,
  statuses,
}: {
  routing: LinearRoutingConfig;
  statuses: ObservedLinearStatus[];
}) {
  const renamed = new Set<string>();
  const unmapped = new Set<string>();
  for (const { mappedNames, name } of statuses) {
    if (!name || classifyLinearStatus(name, routing).route) continue;
    const earlier = linearStatusRoutingName(name, mappedNames, routing);
    const { route } = classifyLinearStatus(earlier, routing);
    if (route) renamed.add(`“${name}” still counts as ${LINEAR_ROUTE_LABELS[route]}.`);
    else unmapped.add(`“${name}”`);
  }
  if (!renamed.size && !unmapped.size) return null;
  return (
    <div className="space-y-1 rounded-content border border-warning/25 bg-warning-soft px-3 py-2 text-[13px] leading-5 text-foreground">
      {unmapped.size ? (
        <p>
          Linked issues use Linear statuses with no action here: {[...unmapped].join(", ")}. Wallie
          leaves their sessions as they are. To give a status an action, add its name above.
        </p>
      ) : null}
      {renamed.size ? <p>Renamed in Linear: {[...renamed].join(" ")}</p> : null}
    </div>
  );
}

export function LinearStatusMappingsEditor({
  canManage,
  observedStatuses = [],
  onSaved,
  routing,
  workspaceId,
}: LinearStatusMappingsEditorProps) {
  const [edits, setEdits] = useState<LinearStatusMappingsDraft | null>(null);
  const draft = edits ?? draftFromConfig(routing);
  const [feedbackMessage, setFeedbackMessage] = useState<FlashMessage | null>(null);

  const saveMappings = useApiAction<LinearStatusMappingsResponse>({
    call: () =>
      fetch(`/api/workspaces/${workspaceId}/linear-routing`, {
        body: JSON.stringify({
          statusMappings: Object.fromEntries(
            LINEAR_ROUTE_KEYS.map((key) => [key, splitStatuses(draft[key])]),
          ),
        }),
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      }),
    errorText: "Couldn’t save Linear routing. Check the status names, then try again.",
    safeError: {
      messages: {
        "Active workspace manager access is required.":
          "Only workspace owners and admins can do this.",
      },
    },
    onSuccess: async (payload) => {
      if (!payload.statusMappings) throw new Error("Missing Linear routing receipt");
      setEdits(null);
      await onSaved?.({ ...routing, statusMappings: payload.statusMappings });
    },
    setFlashMessage: setFeedbackMessage,
    successText: "Status mappings saved.",
  });
  const pending = saveMappings.isBusy;

  function updateStatus(key: LinearRouteKey, value: string) {
    setFeedbackMessage(null);
    setEdits((current) => ({ ...(current ?? draft), [key]: value }));
  }

  return (
    <div className="space-y-4">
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

          <div className="ui-sheet divide-y divide-border">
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
                    value={draft[key]}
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
                  <p className="text-sm font-medium text-foreground">{LINEAR_ROUTE_ACTIONS[key]}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        <UncoveredStatuses routing={routing} statuses={observedStatuses} />
      </section>

      {canManage ? (
        <div className="flex flex-col items-end gap-2">
          <Button
            className="ui-button-primary"
            disabled={pending}
            onClick={() => {
              setFeedbackMessage(null);
              void saveMappings.run();
            }}
            type="button"
          >
            <ActionButtonLabel
              idle="Save status mappings"
              pending={saveMappings.isBusy}
              pendingLabel="Saving…"
            />
          </Button>
          <InlineActionMessage className="w-full" message={feedbackMessage} />
        </div>
      ) : null}
    </div>
  );
}
