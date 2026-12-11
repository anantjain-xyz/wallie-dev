"use client";

import { useEffect, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { EmptyState } from "@/components/ui/page-sections";
import { FactorySelector } from "@/features/factories/factory-selector";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FactoryRunRetentionControls } from "@/features/factory-retention/factory-run-retention-controls";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { readResponseJson, useApiAction } from "@/features/settings/use-api-action";
import {
  runExportListResponseSchema,
  runExportResponseSchema,
  type RunExportSummary,
} from "@/lib/run-exports/contracts";

const exportDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

const statusLabel = {
  queued: "Queued",
  running: "In progress",
  completed: "Ready to download",
  failed: "Failed",
  expired: "Expired",
} satisfies Record<RunExportSummary["status"], string>;

function isPending(job: RunExportSummary) {
  return job.status === "queued" || job.status === "running";
}

function ExportControls({ url, policyVersion }: { url: string; policyVersion: number }) {
  const [jobs, setJobs] = useState<RunExportSummary[] | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState<FlashMessage | null>(null);
  const [actionMessage, setActionMessage] = useState<FlashMessage | null>(null);
  const pendingRequest = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        const { exports } = runExportListResponseSchema.parse(await readResponseJson(response));
        if (controller.signal.aborted) return;
        setJobs(exports);
        setLoadError(null);
        if (exports.some(isPending)) timer = setTimeout(() => void load(), 5000);
      } catch {
        if (!controller.signal.aborted) {
          setJobs(null);
          setLoadError({ kind: "error", text: "Could not load run exports." });
        }
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [url, refresh, policyVersion]);

  const request = useApiAction({
    call: async () => {
      const requestId = pendingRequest.current ?? crypto.randomUUID();
      pendingRequest.current = requestId;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId }),
      }).catch(() => null);
      if (!response || response.status >= 500) {
        throw new Error(
          "Couldn’t confirm the export. Use Request export to check the same request.",
        );
      }
      if (response.status === 409) setRefresh((current) => current + 1);
      return response;
    },
    errorText: "Couldn’t confirm the export. Use Request export to check the same request.",
    onSuccess: (payload) => {
      const receipt = runExportResponseSchema.safeParse(payload);
      if (!receipt.success) {
        throw new Error(
          "Couldn’t confirm the export. Use Request export to check the same request.",
        );
      }
      const job = receipt.data.export;
      pendingRequest.current = null;
      setJobs((current) => [job, ...(current ?? []).filter((item) => item.id !== job.id)]);
      setRefresh((current) => current + 1);
    },
    setFlashMessage: setActionMessage,
    successText: "Export requested. You can close this page while the worker prepares it.",
  });

  return (
    <div className="ui-sheet min-w-0 space-y-4 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* A fixed flex basis keeps the wrap decision independent of the open disclosure. */}
        <div className="min-w-0 flex-[1_1_18rem] space-y-1">
          <h3 className={settingsSubheadingClass}>Exports</h3>
          <p className="max-w-[60ch] text-[13px] leading-5 text-muted">
            Request a private export of retained run history. The manifest lists what’s included and
            what’s unavailable.
          </p>
          <details className="type-secondary text-muted">
            <summary className="w-fit cursor-pointer">Download access and expiry</summary>
            <p className="mt-1 max-w-[60ch]">
              Links expire within 7 days, or sooner if the source expires. Only workspace owners and
              admins can download.
            </p>
          </details>
        </div>
        <button
          className="ui-button-primary min-h-11 shrink-0 sm:min-h-9"
          disabled={!jobs || request.isBusy || jobs.some(isPending)}
          onClick={() => {
            setActionMessage(null);
            void request.run();
          }}
          type="button"
        >
          <ActionButtonLabel
            idle="Request export"
            pending={request.isBusy}
            pendingLabel="Requesting…"
          />
        </button>
      </div>
      <InlineActionMessage message={actionMessage} />
      <InlineActionMessage message={loadError} />
      {loadError ? (
        <button
          className="ui-button min-h-11 sm:min-h-9"
          onClick={() => {
            setLoadError(null);
            setRefresh((current) => current + 1);
          }}
          type="button"
        >
          Retry loading exports
        </button>
      ) : jobs === null ? (
        <p className="text-sm text-muted" role="status">
          Loading exports…
        </p>
      ) : jobs.length ? (
        <ul
          aria-label="Recent run exports"
          className="divide-y divide-border border-t border-border"
        >
          {jobs.map((job) => (
            <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={job.id}>
              <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
                <p className="text-sm font-medium text-foreground" id={`run-export-time-${job.id}`}>
                  Export requested{" "}
                  <time dateTime={job.requestedAt}>
                    {exportDate.format(new Date(job.requestedAt))}
                  </time>
                </p>
                <p aria-live="polite" className="text-xs text-muted">
                  {statusLabel[job.status]}
                  {job.status === "failed" ? " · Request a new export to try again." : null}
                  {job.status === "running" && job.itemCount
                    ? ` · ${job.processedCount} of ${job.itemCount} records`
                    : null}
                  {job.status === "completed" ? (
                    <>
                      {" · Expires "}
                      <time dateTime={job.expiresAt}>
                        {exportDate.format(new Date(job.expiresAt))}
                      </time>
                    </>
                  ) : null}
                </p>
              </div>
              {job.status === "completed" ? (
                <a
                  aria-describedby={`run-export-time-${job.id}`}
                  className="ui-button min-h-11 sm:min-h-9"
                  href={`${url}/${job.id}`}
                >
                  Download manifest
                </a>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          density="compact"
          description="Exports you create will appear here with their download links."
          illustration="archive-box"
          surface="embedded"
          title="No exports yet."
        />
      )}
    </div>
  );
}

type RunHistoryControlsProps = {
  /** Active factories the manager can choose between, in display order; null if they failed to load. */
  factories: FactorySelectionOption[] | null;
  /** The factory chosen through `?factory=`, or null when the request matches none. */
  selectedFactoryId: string | null;
  workspaceId: string;
};

export function RunHistoryControls(props: RunHistoryControlsProps) {
  return <WorkspaceRunHistoryControls key={props.workspaceId} {...props} />;
}

function WorkspaceRunHistoryControls({
  factories,
  selectedFactoryId,
  workspaceId,
}: RunHistoryControlsProps) {
  const [policyVersion, setPolicyVersion] = useState(0);
  const base = `/api/workspaces/${workspaceId}`;
  const factory = factories?.find(({ id }) => id === selectedFactoryId) ?? null;
  const picker = factories?.length ? (
    <FactorySelector factories={factories} selectedValue={factory?.id ?? "unavailable"} />
  ) : null;
  return (
    <div className="space-y-4">
      {factory ? (
        <FactoryRunRetentionControls
          factoryId={factory.id}
          factoryName={factory.name}
          headerAction={picker}
          key={factory.id}
          onSaved={() => setPolicyVersion((version) => version + 1)}
          workspaceId={workspaceId}
        />
      ) : (
        <div className="ui-sheet min-w-0 space-y-3 p-3 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h3 className={settingsSubheadingClass}>Retention</h3>
            {picker}
          </div>
          {factories === null ? (
            <p className="text-sm text-danger" role="alert">
              Couldn’t load factories. Refresh the page to try again.
            </p>
          ) : (
            <EmptyState
              density="compact"
              description={
                factories.length
                  ? "Retention limits are set per factory. Choose an active factory to view its limits."
                  : "Retention limits are set per factory. This workspace has no active factory."
              }
              illustration="all-clear"
              status
              surface="embedded"
              title="Factory unavailable"
            />
          )}
        </div>
      )}
      <ExportControls policyVersion={policyVersion} url={`${base}/run-exports`} />
    </div>
  );
}
