import Link from "next/link";
import { useId, useState, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { SelectField } from "@/components/ui/select";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import {
  routingCanarySelectionSchema,
  type RoutingCanarySelection,
} from "@/lib/model-routing/canary-contracts";
import { routingDraftReceiptFor } from "@/lib/model-routing/draft-contracts";

import { routingDraftEvidenceHrefs } from "./routing-draft-evidence";

export type ReviewedRoutingActivationTarget = {
  activationNumber: number;
  draftId: string;
  digest: string;
  canary?: RoutingCanarySelection;
};

const evidenceLink = "text-accent underline underline-offset-2";

export function ReviewedRoutingActivation({
  activationNumber,
  baselineAvailable,
  draft,
  eligible,
  factoryId,
  onActivate,
  pending,
  restoreFocusRef,
  testHref,
  workspaceSlug,
}: {
  activationNumber: number;
  baselineAvailable: boolean;
  draft: FactoryEditorDocument;
  eligible: boolean;
  factoryId?: string;
  onActivate: (target: ReviewedRoutingActivationTarget) => Promise<void>;
  pending: boolean;
  restoreFocusRef: RefObject<HTMLElement | null>;
  testHref?: string;
  workspaceSlug: string;
}) {
  const [target, setTarget] = useState<ReviewedRoutingActivationTarget | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [rollout, setRollout] = useState<"all" | "canary">("all");
  const [taskClassId, setTaskClassId] = useState("");
  const [candidateShare, setCandidateShare] = useState("");
  const rolloutName = useId();
  const matchesDraft = target?.draftId === draft.id && target.digest === draft.digest;
  const policy = draft.source.modelRouting;
  // A per-stage policy can canary the class of any stage; session-wide routing
  // decides from the first stage, so only its class can be canaried.
  const perStage = policy?.version === 2;
  const stageForSlug = (slug: string) =>
    perStage
      ? draft.source.stages.find((stage) => stage.slug === slug)
      : draft.source.stages[0]?.slug === slug
        ? draft.source.stages[0]
        : undefined;
  const receipts = draft.routingDraftReceipts ?? [];
  // Each rule with a retained receipt can be canaried: its class's stage.
  const reviewedClassIds = new Set(
    policy?.rules
      .filter(({ id }) => routingDraftReceiptFor(receipts, id) !== undefined)
      .map(({ taskClassId }) => taskClassId),
  );
  const canaryClasses =
    policy?.taskClasses.filter(
      ({ id, slug }) => reviewedClassIds.has(id) && stageForSlug(slug) !== undefined,
    ) ?? [];
  const canaryStage = canaryClasses.find(({ id }) => id === taskClassId);
  const canaryStageName = canaryStage ? stageForSlug(canaryStage.slug)?.name : undefined;
  const canaryAvailable = baselineAvailable && canaryClasses.length > 0;
  const canaryMode = rollout === "canary";
  const shareBps = /^(?:\d{1,2}(?:\.\d{1,2})?|\.\d{1,2})$/.test(candidateShare)
    ? Math.round(Number(candidateShare) * 100)
    : null;
  const canary =
    canaryMode && canaryAvailable && canaryClasses.some(({ id }) => id === taskClassId)
      ? routingCanarySelectionSchema.safeParse({ taskClassId, candidateBps: shareBps })
      : null;
  const canActivate =
    eligible &&
    matchesDraft &&
    target.activationNumber === activationNumber &&
    (!canaryMode || canary?.success === true);
  const reviewedEvidence = matchesDraft ? receipts : [];

  async function confirm() {
    if (!canActivate || pending) return;
    setErrorMessage(null);
    try {
      await onActivate({ ...target, ...(canary?.success ? { canary: canary.data } : {}) });
      setTarget(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not activate routing.");
    }
  }

  return (
    <DestructiveConfirmationDialog
      actionDisabled={!canActivate}
      actionLabel={canaryMode ? "Start routing canary" : "Activate routing for new sessions"}
      actionTone="primary"
      description={
        perStage
          ? canaryMode
            ? `The candidate share applies only to the ${canaryStageName ?? "selected"} stage of new sessions, and the canary compares that stage’s runs only. Other stages this policy routes run the previous activation’s routing; a stage either one leaves unrouted runs unrouted. Existing sessions keep their pinned decisions.`
            : "New sessions will route each stage by the rule for the class with its slug. A stage without a rule, or whose rule escalates, runs unrouted. Existing sessions keep their pinned decisions."
          : canaryMode
            ? "The candidate share applies only to new sessions in the selected task class. Existing sessions keep their pinned decisions."
            : "New sessions will use this routing policy. Existing sessions keep their pinned decisions."
      }
      errorMessage={errorMessage}
      onConfirm={() => void confirm()}
      onOpenChange={(open) => {
        setErrorMessage(null);
        setRollout("all");
        setTaskClassId("");
        setCandidateShare("");
        setTarget(
          open && eligible ? { activationNumber, draftId: draft.id, digest: draft.digest } : null,
        );
      }}
      open={target !== null}
      pending={pending}
      pendingLabel={canaryMode ? "Starting canary…" : "Activating routing…"}
      restoreFocusRef={restoreFocusRef}
      title="Activate reviewed routing?"
      trigger={
        <Button className="ui-button-primary" disabled={!eligible} type="button">
          Review routing rollout
        </Button>
      }
    >
      {target ? (
        <div className="mt-4 space-y-3 text-xs">
          <dl className="grid gap-2">
            <div>
              <dt className="text-muted">Expected release</dt>
              <dd className="font-mono">#{target.activationNumber}</dd>
            </div>
            <div>
              <dt className="text-muted">Saved routing draft digest</dt>
              <dd className="break-all font-mono">{target.digest}</dd>
            </div>
          </dl>
          {reviewedEvidence.length > 0 ? (
            <ul aria-label="Reviewed benchmark evidence" className="space-y-3">
              {reviewedEvidence.map((evidence) => {
                const hrefs = routingDraftEvidenceHrefs({ evidence, factoryId, workspaceSlug });
                return (
                  <li className="space-y-1" key={evidence.ruleId}>
                    <p>
                      {evidence.taskClassName} · {evidence.qualityPassRateBps / 100}% passed ·{" "}
                      {evidence.resolvedTrials} resolved trials
                    </p>
                    <p>
                      {evidence.scorerName} · {evidence.suite.name}
                    </p>
                    {evidence.evidenceStageSlug ? (
                      <p>Trials from the {evidence.evidenceStageSlug} stage only</p>
                    ) : null}
                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                      <Link
                        className={evidenceLink}
                        href={hrefs.comparison}
                        prefetch={false}
                        rel="noreferrer"
                        target="_blank"
                      >
                        Exact comparison for {evidence.taskClassName} (opens in a new tab)
                      </Link>
                      <Link
                        className={evidenceLink}
                        href={hrefs.suite}
                        prefetch={false}
                        rel="noreferrer"
                        target="_blank"
                      >
                        Frozen suite for {evidence.taskClassName} (opens in a new tab)
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {matchesDraft && testHref ? (
            <Link
              className={evidenceLink}
              href={testHref}
              prefetch={false}
              rel="noreferrer"
              target="_blank"
            >
              Passing configuration test (opens in a new tab)
            </Link>
          ) : null}
          <fieldset
            disabled={pending}
            className="min-w-0 space-y-2 rounded-content border border-border p-3 text-sm"
          >
            <legend className="px-1 font-medium">Rollout</legend>
            <label className="flex min-h-9 items-center gap-2">
              <input
                checked={!canaryMode}
                className="size-4 accent-accent"
                name={rolloutName}
                onChange={() => setRollout("all")}
                type="radio"
              />
              All new sessions
            </label>
            <label className="flex min-h-9 items-center gap-2">
              <input
                checked={canaryMode}
                className="size-4 accent-accent"
                disabled={!canaryAvailable}
                name={rolloutName}
                onChange={() => setRollout("canary")}
                type="radio"
              />
              Canary rollout
            </label>
            {!canaryAvailable ? (
              <p className="type-secondary text-muted">
                {perStage
                  ? "A canary requires a compatible baseline and retained evidence for the routing rule of one stage."
                  : "A canary requires a compatible baseline and retained evidence for the first stage’s routing rule."}
              </p>
            ) : null}
            {canaryMode ? (
              <div className="grid min-w-0 gap-3 border-t border-border pt-3">
                <SelectField
                  emptyOption={{ label: "Choose a task class", value: "" }}
                  label={perStage ? "Canary stage" : "Canary task class"}
                  onValueChange={setTaskClassId}
                  options={canaryClasses.map(({ id, name, slug }) => ({
                    label: perStage
                      ? `${stageForSlug(slug)?.name ?? slug} stage · rule for class ${slug}`
                      : `${name} (${slug})`,
                    value: id,
                  }))}
                  value={taskClassId}
                  wrap
                />
                <label className="block min-w-0 space-y-1.5">
                  <span className="block font-medium">New routing share (%)</span>
                  <input
                    className="ui-input"
                    min="0.01"
                    max="99.99"
                    step="0.01"
                    type="number"
                    onChange={(event) => setCandidateShare(event.target.value)}
                    value={candidateShare}
                  />
                </label>
                <p className="type-secondary text-muted">
                  {perStage
                    ? "Percentage of new sessions whose stage in this class will use the new routing. Enter 0.01% to 99.99%. The other sessions run that stage on the baseline."
                    : "Percentage of new sessions in this task class that will use the new routing. Enter 0.01% to 99.99%. The other matching sessions use the baseline."}
                </p>
              </div>
            ) : null}
          </fieldset>
        </div>
      ) : null}
    </DestructiveConfirmationDialog>
  );
}
