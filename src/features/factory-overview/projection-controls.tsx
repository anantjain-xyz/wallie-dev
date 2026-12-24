"use client";

import { useLayoutEffect, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { GlassFill } from "@/components/ui/glass";
import {
  projectionHealthSchema,
  type ProjectionAction,
  type ProjectionHealth,
} from "@/features/factory-overview/projection-health-contracts";
import type { FlashMessage } from "@/features/settings/settings-types";
import { toneClass } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import { useSavedValue } from "@/features/settings/use-saved-value";

const confirmations = {
  pause: "Data updates paused.",
  resume: "Data updates resumed.",
  rebuild: "Rebuild requested.",
} satisfies Record<ProjectionAction, string>;
const actionLabels = {
  pause: "Pause data updates",
  resume: "Resume data updates",
  rebuild: "Rebuild data",
} satisfies Record<ProjectionAction, string>;
const actionDescriptions = {
  pause: "Flow and delivery reports stop updating. Sessions and outcome capture continue.",
  resume: "Reporting updates resume. A queued rebuild can start when reporting resumes.",
  rebuild:
    "Queue a rebuild of flow and delivery reports from captured outcomes. If reporting is paused, the rebuild waits until it resumes.",
} satisfies Record<ProjectionAction, string>;
const pendingLabels = {
  pause: "Pausing…",
  resume: "Resuming…",
  rebuild: "Requesting rebuild…",
} satisfies Record<ProjectionAction, string>;

export function ProjectionControls({
  disabled: locked = false,
  evaluatedAt,
  factoryId,
  onBusyChange,
  onHealthChange,
  workspaceId,
  paused: serverPaused,
  rebuilding: serverRebuilding,
}: {
  disabled?: boolean;
  /**
   * When the server read the health shown in `paused` and `rebuilding`. Each
   * read is newer, so a refresh that lands with the same state as before (a
   * rebuild that already finished) still replaces the saved state.
   */
  evaluatedAt?: string;
  factoryId: string;
  onBusyChange?: (busy: boolean) => void;
  onHealthChange?: (health: ProjectionHealth) => void;
  workspaceId: string;
  paused: boolean;
  rebuilding: boolean;
}) {
  // Without a health callback, show the health the command returned while the
  // page refreshes in the background.
  const [state, save] = useSavedValue({
    paused: serverPaused,
    rebuilding: serverRebuilding,
    evaluatedAt,
  });
  const { paused, rebuilding } = state;
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [actionInFlight, setActionInFlight] = useState<ProjectionAction | null>(null);
  const command = useApiAction<unknown, [ProjectionAction]>({
    call: (action) => {
      setActionInFlight(action);
      setMessage(null);
      return fetch(`/api/workspaces/${workspaceId}/factories/${factoryId}/projection-control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
    },
    errorText: "Couldn’t update analytics data.",
    successText: (_, [action]) => confirmations[action],
    setFlashMessage: setMessage,
    onSuccess: (receipt, [action]) => {
      if (onHealthChange) {
        const health = projectionHealthSchema.safeParse(receipt);
        if (!health.success)
          throw new Error("Could not confirm reporting status. Reopen Reporting to check it.");
        onHealthChange(health.data);
      } else {
        const health = projectionHealthSchema.safeParse(receipt);
        save(
          health.success
            ? {
                paused: health.data.paused,
                rebuilding:
                  health.data.rebuild.state === "queued" ||
                  health.data.rebuild.state === "building",
                evaluatedAt: health.data.evaluatedAt,
              }
            : {
                paused: action === "rebuild" ? paused : action === "pause",
                rebuilding: rebuilding || action === "rebuild",
                evaluatedAt: state.evaluatedAt,
              },
        );
      }
    },
  });
  const busy = command.isBusy;
  useLayoutEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const activeAction = busy ? actionInFlight : null;
  const activeToggleAction =
    activeAction === "pause" || activeAction === "resume" ? activeAction : null;
  const toggleAction = paused ? "resume" : "pause";
  const result = busy ? null : message;
  function run(action: ProjectionAction) {
    if (locked || busy || (rebuilding && action === "rebuild")) return;
    void command.run(action);
  }

  return (
    <div className="space-y-2 border-t border-border px-4 py-3 sm:px-5">
      <div className="flex flex-wrap gap-2" aria-busy={busy}>
        {([toggleAction, "rebuild"] as const).map((action) => {
          const isRebuild = action === "rebuild";
          const disabled = locked || busy || (isRebuild && rebuilding);
          const pending = isRebuild
            ? activeAction === "rebuild"
              ? "rebuild"
              : null
            : activeToggleAction;
          return (
            <AlertDialog key={isRebuild ? "rebuild" : "toggle"}>
              <AlertDialogTrigger asChild>
                <Button
                  aria-disabled={disabled}
                  className="ui-button min-h-9 px-3 py-1.5 text-sm aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                  onClick={(event) => {
                    if (disabled) event.preventDefault();
                  }}
                  type="button"
                >
                  <ActionButtonLabel
                    idle={actionLabels[action]}
                    pending={pending !== null}
                    pendingLabel={pendingLabels[pending ?? action]}
                  />
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent
                title={`${actionLabels[action]}?`}
                description={actionDescriptions[action]}
              >
                <AlertDialogFooter className="flex-wrap">
                  <AlertDialogCancel className="ui-button">
                    <GlassFill />
                    Cancel
                  </AlertDialogCancel>
                  <AlertDialogAction className="ui-button" onClick={() => run(action)}>
                    <GlassFill />
                    {actionLabels[action]}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          );
        })}
      </div>
      <div
        className={
          result
            ? `type-secondary rounded-content border px-3 py-2 ${toneClass(result.kind)}`
            : undefined
        }
        role="status"
      >
        {result?.text ??
          (activeAction && <span className="sr-only">{pendingLabels[activeAction]}</span>)}
      </div>
    </div>
  );
}
