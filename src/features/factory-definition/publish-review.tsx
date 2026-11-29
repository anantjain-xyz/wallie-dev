import Link from "next/link";
import { useState, type ReactNode } from "react";

import { formatUtcTimestamp } from "@/components/shared/time-format";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import type { CandidateSmokeTest } from "@/lib/factory-definitions/candidate-smoke-contracts";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";

import { FactoryEditorRequestError } from "./editor-requests";
import { validationField } from "./validation-fields";

export type PublishTarget = {
  draftId: string;
  digest: string;
  activationNumber: number;
  testId: string;
};

export function PublishReview({
  activationNumber,
  draft,
  passingTest,
  testHref,
  pending,
  reason,
  recoveryHref,
  diff,
  changeCount,
  onPublish,
}: {
  activationNumber: number;
  draft: FactoryEditorDocument;
  passingTest: CandidateSmokeTest | undefined;
  testHref?: string;
  pending: boolean;
  reason: string | null;
  recoveryHref?: string;
  diff: ReactNode;
  changeCount: number;
  onPublish: (target: PublishTarget) => Promise<void>;
}) {
  const [confirmation, setConfirmation] = useState<PublishTarget | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const shadow = Boolean(draft.source.modelRouting);
  const effect = shadow
    ? "New sessions will use this definition. Routing will record what it would choose without changing how those sessions run. Existing sessions keep their pinned configuration."
    : "New sessions in this factory will use this definition. Existing sessions keep their pinned configuration.";
  const ready = !reason && Boolean(passingTest);
  const matches =
    confirmation?.draftId === draft.id &&
    confirmation.digest === draft.digest &&
    confirmation.activationNumber === activationNumber &&
    confirmation.testId === passingTest?.id;
  const changes = `${changeCount} changed ${changeCount === 1 ? "setting or stage" : "settings or stages"}`;
  const { execution, delivery } = draft.stagedPolicies ?? {};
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
  return (
    <section
      aria-label="Publish saved draft"
      className="min-w-0 scroll-mt-8 space-y-3 border-t border-border pt-4"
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
        {reason ? (
          <p className="type-secondary text-muted">
            {reason}
            {recoveryHref ? (
              <>
                {" "}
                <a className="text-accent underline underline-offset-2" href={recoveryHref}>
                  {recoveryHref === "#saved-draft-tests"
                    ? "Go to configuration tests"
                    : recoveryHref === "#definition-edit-controls"
                      ? "Go to draft actions"
                      : recoveryHref === "#draft-conflict"
                        ? "Review the conflict"
                        : "Go to change status"}
                </a>
              </>
            ) : null}
          </p>
        ) : null}
      </div>
      <details
        className="min-w-0 space-y-3"
        onToggle={(event) => setDiffOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer py-2 text-sm font-medium">
          Compare saved draft · {changes}
        </summary>
        {diffOpen ? (
          <>
            {policies.length ? (
              <section
                aria-label="Staged policy requirements"
                className="space-y-4 rounded-[4px] border border-border p-3"
              >
                <p className="type-secondary text-muted">
                  Publication creates policy revisions from these requirements.
                </p>
                {policies.map(({ title, requirements }) => (
                  <div className="space-y-2" key={title}>
                    <h3 className="text-sm font-medium">{title}</h3>
                    <dl className="grid gap-2 text-xs sm:grid-cols-2">
                      {requirements.map(([label, value]) => (
                        <div className="min-w-0 break-words" key={label}>
                          <dt className="text-muted">{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </section>
            ) : null}
            {diff}
          </>
        ) : null}
      </details>
      <DestructiveConfirmationDialog
        actionDisabled={!ready || !matches}
        actionLabel={shadow ? "Publish in shadow mode" : "Publish draft"}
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
          <button className="ui-button" disabled={!ready || pending} type="button">
            Review publication
          </button>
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
          <dl className="mt-4 space-y-2 text-xs">
            <div>
              <dt className="text-muted">Saved draft digest</dt>
              <dd className="font-mono [overflow-wrap:anywhere]">{confirmation.digest}</dd>
            </div>
            <div>
              <dt className="text-muted">Compared with</dt>
              <dd>
                {confirmation.activationNumber
                  ? `Published activation #${confirmation.activationNumber}`
                  : "No published definition"}{" "}
                · {changes}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Passing configuration test</dt>
              <dd className="font-mono [overflow-wrap:anywhere]">{confirmation.testId}</dd>
            </div>
          </dl>
        ) : null}
      </DestructiveConfirmationDialog>
    </section>
  );
}
