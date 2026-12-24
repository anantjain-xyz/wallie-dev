import Link from "next/link";
import { useId, useState, type ReactNode } from "react";

import { formatUtcTimestamp } from "@/components/shared/time-format";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import type { CandidateSmokeTest } from "@/lib/factory-definitions/candidate-smoke-contracts";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";

import { FactoryEditorRequestError } from "./editor-requests";
import type { PublishReadiness } from "./publish-readiness";
import { validationField } from "./validation-fields";

export type PublishTarget = {
  draftId: string;
  digest: string;
  activationNumber: number;
  testId: string;
};

/** What publishing will pin as policy revisions, shown with the draft's changes. */
export function StagedPolicyRequirements({
  stagedPolicies,
}: {
  stagedPolicies: FactoryEditorDocument["stagedPolicies"];
}) {
  const { execution, delivery } = stagedPolicies ?? {};
  const policies = [
    ...(execution
      ? [
          {
            title: "Staged execution policy",
            requirements: [
              ["Maximum repair attempts", execution.maxRepairAttempts],
              ["Maximum agent execution time", `${execution.maxExecutionMs / 1000} seconds`],
              ["Maximum total tokens", execution.maxTotalTokens ?? "No limit"],
              [
                "Maximum cost",
                execution.maxCostUsd === null ? "No limit" : `${execution.maxCostUsd} USD`,
              ],
            ],
          },
        ]
      : []),
    ...(delivery
      ? [
          {
            title: "Staged delivery policy",
            requirements: [
              [
                "Delivery mode",
                delivery.deliveryMode === "code" ? "Code delivery" : "Analysis only",
              ],
              ["Required GitHub checks", delivery.requiredChecks.join(", ") || "None"],
              ["Required validation evidence", delivery.requiredEvidence.join(", ") || "None"],
              ["Minimum GitHub approvals", delivery.minimumApprovals],
              ["Maximum evidence age", `${delivery.freshnessSeconds} seconds`],
              ["Code owner review", delivery.requireCodeOwnerReview ? "Required" : "Not required"],
              [
                "Resolved blocking review threads",
                delivery.requireResolvedThreads ? "Required" : "Not required",
              ],
              [
                "Final artifact approval",
                delivery.requireArtifactApprovalForDelivery ? "Required" : "Not required",
              ],
            ],
          },
        ]
      : []),
  ];
  if (!policies.length) return null;
  return (
    <section
      aria-label="Staged policy requirements"
      className="space-y-4 rounded-content border border-border p-3"
    >
      <p className="type-secondary text-muted">
        Publication creates policy revisions from these requirements.
      </p>
      {policies.map(({ title, requirements }) => (
        <div className="space-y-2" key={title}>
          <h3 className="text-sm font-medium">{title}</h3>
          <MetadataList>
            {requirements.map(([label, value]) => (
              <MetadataItem key={label} label={label} value={value} />
            ))}
          </MetadataList>
        </div>
      ))}
    </section>
  );
}

/** The configuration test actions Publish offers for the saved draft. */
export type PublishTestControls = {
  canStart: boolean;
  pending: "start" | "cancel" | null;
  actionError: string | null;
  onStart: () => void;
  onCancel: (testId: string) => void;
  onRefresh: () => void;
  onViewEvidence: (testId: string) => void;
};

export function PublishReview({
  activationNumber,
  draft,
  passingTest,
  testHref,
  pending,
  readiness,
  test,
  history,
  historyOpen: initialHistoryOpen = false,
  changeCount,
  onPublish,
}: {
  activationNumber: number;
  draft: FactoryEditorDocument;
  passingTest: CandidateSmokeTest | undefined;
  testHref?: string;
  pending: boolean;
  readiness: PublishReadiness;
  test: PublishTestControls;
  /** Receipts for this draft, shown in a collapsible history. */
  history?: ReactNode;
  historyOpen?: boolean;
  changeCount: number;
  onPublish: (target: PublishTarget) => Promise<void>;
}) {
  const [confirmation, setConfirmation] = useState<PublishTarget | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [historyOpen, setHistoryOpen] = useState(initialHistoryOpen);
  const reasonId = useId();
  const effectId = useId();
  const { state, reason, recovery, latest } = readiness;
  const shadow = Boolean(draft.source.modelRouting);
  const effect = shadow
    ? "New sessions will use this definition. Routing will record what it would choose without changing how those sessions run. Existing sessions keep their pinned configuration."
    : "New sessions in this factory will use this definition. Existing sessions keep their pinned configuration.";
  const ready = state === "ready" && Boolean(passingTest);
  const testAction =
    state === "needs-test" || state === "failed" || state === "testing" || state === "unavailable";
  const matches =
    confirmation?.draftId === draft.id &&
    confirmation.digest === draft.digest &&
    confirmation.activationNumber === activationNumber &&
    confirmation.testId === passingTest?.id;
  const changes = `${changeCount} changed ${changeCount === 1 ? "setting or stage" : "settings or stages"}`;
  return (
    <section
      aria-label="Publish saved draft"
      className="min-w-0 scroll-mt-8 space-y-3"
      id="publish-review"
      tabIndex={-1}
    >
      <div className="space-y-1">
        <p className="text-sm font-medium">
          Saved draft · <span className="font-mono">{draft.digest.slice(0, 12)}</span>
        </p>
        <p className="type-secondary text-muted">{effect}</p>
        {passingTest && testHref ? (
          <Link
            className="text-sm text-accent underline underline-offset-2"
            href={testHref}
            target="_blank"
            rel="noreferrer"
          >
            Passing configuration test ·{" "}
            {formatUtcTimestamp(passingTest.finishedAt ?? passingTest.createdAt)}
            <span className="sr-only"> (opens in a new tab)</span>
          </Link>
        ) : null}
      </div>
      <div aria-live="polite" className="space-y-1" id={reasonId}>
        {state === "blocked" ? (
          <p className="text-sm font-medium text-foreground">Can’t publish yet</p>
        ) : state === "testing" ? (
          <p className="text-sm font-medium text-foreground">Testing configuration…</p>
        ) : state === "failed" ? (
          <p className="text-sm font-medium text-danger">Configuration test didn’t pass</p>
        ) : null}
        {reason && reason !== "Testing configuration…" ? (
          <p className="type-secondary text-muted">
            {reason}
            {recovery ? (
              <>
                {" "}
                <a className="text-accent underline underline-offset-2" href={recovery.href}>
                  {recovery.label}
                </a>
              </>
            ) : null}
          </p>
        ) : null}
        {state === "needs-test" || state === "failed" ? (
          <p className="type-secondary text-muted" id={effectId}>
            Runs in a utility sandbox. It doesn’t start a session.
          </p>
        ) : null}
        {test.actionError ? <p className="text-sm text-danger">{test.actionError}</p> : null}
      </div>
      <p className="type-secondary text-muted">
        <a className="text-accent underline underline-offset-2" href="#saved-draft-diff">
          {changes}
        </a>{" "}
        compared with the current release.
      </p>
      {testAction ? (
        <div className="flex flex-wrap items-center gap-2">
          {state === "needs-test" || state === "failed" ? (
            <Button
              aria-describedby={`${reasonId} ${effectId}`}
              className="ui-button"
              disabled={!test.canStart || test.pending !== null}
              onClick={test.onStart}
              type="button"
            >
              <ActionButtonLabel
                idle={state === "failed" ? "Retest configuration" : "Run configuration test"}
                pending={test.pending === "start"}
                pendingLabel="Requesting test…"
              />
            </Button>
          ) : state === "testing" ? (
            <Button
              aria-describedby={reasonId}
              className="ui-button"
              disabled={test.pending !== null || latest?.status !== "running"}
              onClick={() => latest && test.onCancel(latest.id)}
              type="button"
            >
              <ActionButtonLabel
                idle="Cancel test"
                pending={test.pending === "cancel"}
                pendingLabel="Canceling…"
              />
            </Button>
          ) : (
            <Button
              aria-describedby={reasonId}
              className="ui-button"
              onClick={test.onRefresh}
              type="button"
            >
              Retry loading tests
            </Button>
          )}
          {state === "failed" && latest ? (
            <button
              className="inline-flex min-h-11 items-center text-sm font-medium text-accent underline underline-offset-2"
              onClick={() => {
                setHistoryOpen(true);
                test.onViewEvidence(latest.id);
              }}
              type="button"
            >
              View evidence
            </button>
          ) : null}
        </div>
      ) : null}
      <DestructiveConfirmationDialog
        actionDisabled={!ready || !matches}
        actionLabel={shadow ? "Publish in shadow mode" : "Publish draft"}
        actionTone="primary"
        description={effect}
        errorMessage={error?.message}
        onConfirm={() => {
          if (!ready || !matches || !confirmation) return;
          void onPublish(confirmation).then(
            () => setConfirmation(null),
            (cause: unknown) =>
              setError(cause instanceof Error ? cause : new Error("Could not publish this draft.")),
          );
        }}
        onOpenChange={(open) => {
          setError(null);
          setConfirmation(
            open && ready && passingTest
              ? {
                  draftId: draft.id,
                  digest: draft.digest,
                  activationNumber,
                  testId: passingTest.id,
                }
              : null,
          );
        }}
        open={Boolean(confirmation)}
        pending={pending}
        pendingLabel="Publishing…"
        title="Publish this draft?"
        trigger={
          testAction ? null : (
            <Button
              aria-describedby={reason ? reasonId : undefined}
              className="ui-button"
              disabled={!ready || pending}
              type="button"
            >
              Review publication
            </Button>
          )
        }
      >
        {error instanceof FactoryEditorRequestError && error.diagnostics.length ? (
          <ul
            aria-label="Publish validation diagnostics"
            className="list-disc space-y-1 break-words pl-5 text-sm text-danger"
          >
            {error.diagnostics.map(({ path, message }, index) => (
              <li key={index}>
                {validationField(path, draft.source).label}: {message}
              </li>
            ))}
          </ul>
        ) : null}
        {confirmation ? (
          <MetadataList className="mt-3 sm:grid-cols-1">
            <MetadataItem label="Saved draft digest" copyValue={confirmation.digest} />
            <MetadataItem
              label="Compared with"
              value={`${confirmation.activationNumber ? `Release #${confirmation.activationNumber}` : "No release"} · ${changes}`}
            />
            <MetadataItem
              label="Passing configuration test"
              copyLabel="Receipt ID"
              copyValue={confirmation.testId}
            />
          </MetadataList>
        ) : null}
      </DestructiveConfirmationDialog>
      {history ? (
        <details
          className="group border-t border-border pt-3"
          onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
          open={historyOpen}
        >
          <summary className="cursor-pointer text-sm font-medium text-foreground">
            Configuration test history
          </summary>
          <div className="mt-3">{history}</div>
        </details>
      ) : null}
    </section>
  );
}
