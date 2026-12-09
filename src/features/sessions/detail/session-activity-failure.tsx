"use client";

import { SessionActivityPlaceholder } from "./session-activity-presentation";

import { usePublishExecutionUnavailable } from "@/features/sessions/detail/execution-summary";

import { useSessionRefresh } from "@/features/sessions/detail/session-refresh-context";

import { ActionButtonLabel } from "@/components/ui/action-feedback";

export function SessionActivityFailure() {
  usePublishExecutionUnavailable();
  const { refresh, pending } = useSessionRefresh();

  return (
    <SessionActivityPlaceholder>
      <div className="rounded-content border border-border bg-control-muted p-4">
        <p className="text-sm font-medium text-foreground" role="status">
          Couldn’t load run history.
        </p>
        <button
          className="ui-button mt-3 min-h-11 sm:min-h-9"
          type="button"
          disabled={pending}
          onClick={refresh}
        >
          <ActionButtonLabel
            idle="Reload run history"
            pending={pending}
            pendingLabel="Loading run history…"
          />
        </button>
      </div>
    </SessionActivityPlaceholder>
  );
}
