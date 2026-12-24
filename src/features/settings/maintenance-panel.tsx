"use client";

import { useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  maintenanceTickResponseSchema,
  type MaintenanceTickResponse,
} from "@/lib/maintenance/contracts";

const unconfirmed =
  "Couldn’t confirm maintenance. Check Runs and Sessions for changes before running it again.";

function resultMessage({
  cleanup,
  reconciliation,
  githubVerification,
}: MaintenanceTickResponse): FlashMessage {
  const issues: string[] = [];
  if (!cleanup || cleanup.incomplete) issues.push("Stalled-job recovery did not finish.");
  if (!reconciliation || reconciliation.incomplete)
    issues.push("Some Linear checks did not finish.");
  if (reconciliation?.skipped) {
    issues.push("No Linear connection. Connect Linear in Integrations to check linked sessions.");
  }
  if (reconciliation?.rateLimited) {
    issues.push(
      "Linear paused checks because of its rate limit. Wait for it to reset before retrying.",
    );
  }
  if (!githubVerification) {
    issues.push("GitHub verification did not finish.");
  } else {
    const { checked, failed, refreshed, limited, incomplete } = githubVerification;
    if (incomplete) issues.push("GitHub verification did not finish.");
    if (failed) {
      issues.push(
        `GitHub verification failed for ${failed} ${failed === 1 ? "pull request" : "pull requests"}.`,
      );
    }
    if (checked > refreshed + failed) issues.push("Some GitHub checks could not be saved.");
    if (limited)
      issues.push(
        "GitHub reached its per-run limit. The scheduled worker checks for remaining work.",
      );
  }
  if (!cleanup && !reconciliation && !githubVerification) {
    return { kind: "error", text: "Maintenance could not finish any checks. Try again later." };
  }
  if (issues.length)
    return {
      kind: "info",
      text: `Maintenance finished with incomplete checks. ${issues.join(" ")}`,
    };
  return {
    kind: "success",
    text: "Maintenance finished. Open Maintenance results to see what changed.",
  };
}

const countFormat = new Intl.NumberFormat();

function SummaryCell({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-1 rounded-content border border-border bg-canvas/50 px-3 py-2">
      <dt className="type-label text-muted">{label}</dt>
      <dd className="text-[13px] font-semibold tabular-nums text-foreground">
        {countFormat.format(value)}
      </dd>
    </div>
  );
}

export function MaintenancePanel({
  workspaceId,
  workspaceName,
}: {
  workspaceId: string;
  workspaceName: string;
}) {
  const [result, setResult] = useState<MaintenanceTickResponse | null>(null);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const runMaintenance = useApiAction<unknown>({
    call: async () => {
      const response = await fetch(`/api/workspaces/${workspaceId}/maintenance/tick`, {
        method: "POST",
      }).catch(() => null);
      if (
        !response ||
        response.status >= 500 ||
        (response.ok &&
          !(await response
            .clone()
            .json()
            .catch(() => null)))
      ) {
        throw new Error(unconfirmed);
      }
      if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After"));
        const error =
          Number.isSafeInteger(seconds) && seconds > 0
            ? `Too many requests. Try again in ${countFormat.format(seconds)} ${seconds === 1 ? "second" : "seconds"}.`
            : "Too many requests. Try again later.";
        return Response.json({ error }, { status: 429 });
      }
      return response;
    },
    errorText: unconfirmed,
    onSuccess: (payload) => {
      const parsed = maintenanceTickResponseSchema.safeParse(payload);
      if (!parsed.success) {
        throw new Error(unconfirmed);
      }
      setResult(parsed.data);
      setMessage(resultMessage(parsed.data));
    },
    setFlashMessage: setMessage,
  });

  return (
    <div className="ui-sheet space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-[68ch] flex-[1_1_18rem] break-words text-[13px] leading-5 text-muted">
          In <strong className="font-medium text-foreground">{workspaceName}</strong>, this can
          retry stalled jobs, mark jobs as failed, stop their sandboxes, and archive sessions linked
          to closed Linear issues. It also checks linked GitHub pull requests.
        </p>
        <Button
          type="button"
          className="ui-button-primary min-h-11 gap-1.5 sm:min-h-9"
          disabled={runMaintenance.isBusy}
          onClick={() => {
            setResult(null);
            setMessage(null);
            void runMaintenance.run();
          }}
        >
          <ActionButtonLabel
            idle="Run maintenance"
            pending={runMaintenance.isBusy}
            pendingLabel="Running…"
          />
        </Button>
      </div>
      <InlineActionMessage message={message} />
      {result ? (
        <details className="type-secondary text-muted">
          <summary className="min-h-11 w-fit cursor-pointer py-2 hover:text-foreground sm:min-h-9">
            Maintenance results
          </summary>
          <dl className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {result.cleanup ? (
              <>
                <SummaryCell
                  label="Stalled runs marked failed"
                  value={result.cleanup.stalledRunIds.length}
                />
                <SummaryCell
                  label="Jobs queued for retry"
                  value={result.cleanup.retriedJobIds.length}
                />
                <SummaryCell
                  label="Jobs marked failed"
                  value={result.cleanup.terminalErroredJobIds.length}
                />
                <SummaryCell
                  label="Stalled-run sandboxes stopped"
                  value={result.cleanup.stoppedSandboxIds.length}
                />
              </>
            ) : null}
            {result.reconciliation ? (
              <>
                <SummaryCell
                  label="Linear-linked sessions checked"
                  value={result.reconciliation.checked}
                />
                <SummaryCell
                  label="Linear-linked sessions archived"
                  value={result.reconciliation.canceled}
                />
              </>
            ) : null}
            {result.githubVerification ? (
              <>
                <SummaryCell
                  label="GitHub checks attempted"
                  value={result.githubVerification.checked}
                />
                <SummaryCell
                  label="GitHub checks refreshed"
                  value={result.githubVerification.refreshed}
                />
                <SummaryCell
                  label="GitHub checks failed"
                  value={result.githubVerification.failed}
                />
              </>
            ) : null}
          </dl>
        </details>
      ) : null}
    </div>
  );
}
