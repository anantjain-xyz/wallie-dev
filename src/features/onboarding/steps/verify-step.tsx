"use client";

import { useEffect, useRef, useState } from "react";

import { TimeDisplay } from "@/components/shared/time-display";
import { Disclosure } from "@/components/ui/disclosure";
import { capabilityNames, sandboxCapabilityDetail } from "@/features/onboarding/check-presentation";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { capabilityCheckMatchesCurrentSetup } from "@/features/onboarding/runtime-readiness";
import { SetupCheck } from "@/features/onboarding/setup-check";
import { buildSetupCheckRows, describeSetupCheck } from "@/features/onboarding/setup-check-rows";
import { SetupCheckTable } from "@/features/onboarding/setup-check-table";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import {
  getSetupVerificationChecklist,
  getVerificationRecovery,
  onboardingWorkspaceActionError,
} from "@/features/onboarding/verification-presentation";
import type {
  SandboxCapabilityCheckLatestResponse,
  SandboxCapabilityCheckResponse,
  SandboxCapabilityCheckState,
} from "@/lib/sandbox-capabilities/contracts";

import { verifyStepActionState, type VerifyStepPending } from "./action-states";
import type { OnboardingStepProps } from "./types";

export function updateSandboxCapabilityCheckInData(
  currentData: WorkspaceOnboardingData,
  check: SandboxCapabilityCheckState,
): WorkspaceOnboardingData {
  return {
    ...currentData,
    setupHealth: {
      ...currentData.setupHealth,
      latestSandboxCapabilityCheck: check,
    },
  };
}

const verificationFormId = "onboarding-verification";

const sandboxNames = {
  daytona: "Daytona",
  e2b: "E2B",
  fake: "Local test sandbox",
  vercel: "Vercel Sandbox",
};

export default function VerifyStep({
  data,
  initialNow = "1970-01-01T00:00:00.000Z",
  isSaving,
  onDataChange,
  onFinishSetup,
  onRefresh,
  onSelectStep,
  onStepActionStateChange,
  onVerificationPendingChange,
  verificationChecklist,
  verificationNeedsRefresh,
}: OnboardingStepProps) {
  const check = data.setupHealth.latestSandboxCapabilityCheck;
  const [isStarting, setIsStarting] = useState(false);
  const [primaryPending, setPrimaryPending] = useState<VerifyStepPending>(null);
  const startingRef = useRef(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const primaryRepositoryId = data.setupHealth.primaryRepositoryProfile.repositoryId;
  const checklist = verificationChecklist ?? getSetupVerificationChecklist(data);
  const firstBlocker = checklist.find((item) => !item.passed);
  const needsRepair = getVerificationRecovery(data, firstBlocker);
  const isPolling = check?.status === "running";
  const canRunCapabilityCheck =
    data.canManage &&
    Boolean(primaryRepositoryId) &&
    !needsRepair &&
    !verificationNeedsRefresh &&
    !isSaving &&
    !isStarting &&
    !isPolling;
  const checkIsCurrent = capabilityCheckMatchesCurrentSetup(data.setupHealth);
  const checkRepository =
    check &&
    data.github.repositories.find((repository) => repository.id === check.githubRepositoryId);
  const isComplete = data.onboarding.status === "completed";
  const hasCompletedBefore = isComplete || data.onboarding.completedAt !== null;
  const checking = isStarting || firstBlocker?.statusLabel === "Running";
  const failed = firstBlocker?.id === "sandbox" && firstBlocker.statusLabel === "Failed";
  const stale =
    firstBlocker?.id === "sandbox" &&
    (firstBlocker.statusLabel === "Stale" ||
      (firstBlocker.statusLabel === "Not started" && Boolean(check)));
  const firstFailedCapability = failed
    ? Object.entries(check?.capabilities ?? {}).find(
        ([, result]) => result?.ok === false && result.detail,
      )
    : null;
  const statusTitle = verificationNeedsRefresh
    ? "Refresh verification checks"
    : needsRepair
      ? needsRepair.title
      : checking
        ? "Checking your setup…"
        : failed
          ? "Verification failed"
          : stale
            ? "Setup has changed"
            : firstBlocker
              ? "Setup isn’t verified yet"
              : "Setup is ready";
  const statusDetail = verificationNeedsRefresh
    ? "Refresh the checks to see what still needs attention."
    : needsRepair && firstBlocker
      ? describeSetupCheck(firstBlocker, data)
      : checking
        ? "Checking the repository, agent, and sandbox."
        : failed
          ? firstFailedCapability
            ? `${capabilityNames[firstFailedCapability[0] as keyof typeof capabilityNames] ?? "A capability"} didn’t pass. Open Last check details for the result.`
            : "Verification didn’t pass. Open Last check details to see what failed."
          : stale
            ? isPolling
              ? "The previous check is still running. Verify again when it finishes."
              : "The previous result doesn’t verify the current repository, agent, and sandbox."
            : firstBlocker
              ? "Verify the current repository, agent, and sandbox."
              : "The current repository, agent, and sandbox have passed verification.";
  const rows = buildSetupCheckRows(data, { checklist, verificationStarting: isStarting });

  async function runPrimary(
    pending: Exclude<VerifyStepPending, "starting" | null>,
    run: () => Promise<unknown>,
  ) {
    setPrimaryPending(pending);
    try {
      await run();
    } finally {
      setPrimaryPending(null);
    }
  }

  function refreshChecks() {
    void runPrimary("refreshing", () => onRefresh("verify:refresh"));
  }

  // The footer's Continue carries the step's primary action; it starts a capability check by
  // submitting this step's form, like the Sandbox check row.
  useReportStepActionState(
    onStepActionStateChange,
    verifyStepActionState(data, {
      checklist,
      formId: verificationFormId,
      needsRefresh: Boolean(verificationNeedsRefresh),
      onFinish: () => void runPrimary("finishing", () => onFinishSetup?.() ?? Promise.resolve()),
      onOpenStep: onSelectStep,
      onRefresh: refreshChecks,
      pending: isStarting ? "starting" : primaryPending,
    }),
  );
  // While the shown results need refreshing, a capability check can't start: the row that would
  // run one offers the footer's Refresh checks instead, through the same refresh.
  const runVerification = verificationNeedsRefresh
    ? {
        disabled: isSaving,
        form: verificationFormId,
        label: "Refresh checks",
        onClick: refreshChecks,
      }
    : { disabled: !canRunCapabilityCheck, form: verificationFormId };
  const adminHandoff =
    needsRepair?.handoff ??
    (!firstBlocker
      ? "finish setup"
      : checking
        ? "follow up on the verification result"
        : "verify the current setup");

  useEffect(() => {
    if (!data.canManage || !primaryRepositoryId || check?.status !== "running") return;

    const controller = new AbortController();
    let polling = false;
    const timer = window.setInterval(async () => {
      if (polling) return;
      polling = true;
      const fallback = "Couldn’t refresh verification status. Wallie will check again.";
      try {
        const response = await fetch(
          `/api/workspaces/${data.workspace.id}/sandbox-capability-check?repositoryId=${encodeURIComponent(primaryRepositoryId)}`,
          {
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          },
        );
        const body = (await response.json().catch(() => null)) as
          | (SandboxCapabilityCheckLatestResponse & { error?: string })
          | null;
        if (!response.ok || !body?.check) {
          if (!controller.signal.aborted)
            setVerifyError(onboardingWorkspaceActionError(response.status, body) ?? fallback);
          return;
        }
        if (controller.signal.aborted) return;
        const nextCheck = body.check;
        setVerifyError(null);
        onDataChange((currentData) => updateSandboxCapabilityCheckInData(currentData, nextCheck));
        if (nextCheck.status === "success" || nextCheck.status === "error") {
          window.clearInterval(timer);
        }
      } catch {
        if (!controller.signal.aborted) setVerifyError(fallback);
      } finally {
        polling = false;
      }
    }, 2000);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [check?.status, data.canManage, data.workspace.id, onDataChange, primaryRepositoryId]);

  async function runCapabilityCheck() {
    if (!canRunCapabilityCheck || !primaryRepositoryId || startingRef.current) return;
    startingRef.current = true;
    setIsStarting(true);
    onVerificationPendingChange?.(true);
    setVerifyError(null);

    try {
      const response = await fetch(
        `/api/workspaces/${data.workspace.id}/sandbox-capability-check`,
        {
          body: JSON.stringify({ repositoryId: primaryRepositoryId }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      const body = (await response.json().catch(() => null)) as
        | (SandboxCapabilityCheckResponse & { error?: string })
        | null;
      if (!response.ok || !body?.check) {
        setVerifyError(
          onboardingWorkspaceActionError(response.status, body) ??
            "Couldn’t start verification. Try again.",
        );
        return;
      }
      onDataChange((currentData) => updateSandboxCapabilityCheckInData(currentData, body.check));
    } catch {
      setVerifyError("Couldn’t start verification. Try again.");
    } finally {
      startingRef.current = false;
      setIsStarting(false);
      onVerificationPendingChange?.(false);
    }
  }

  return (
    <form
      id={verificationFormId}
      className="space-y-4 sm:space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void runCapabilityCheck();
      }}
    >
      <div className="space-y-3 sm:space-y-3.5">
        <div className="max-w-[68ch] space-y-1" role="status" aria-live="polite">
          <h3 className="type-section-title text-[20px] leading-tight sm:text-[24px]">
            {statusTitle}
          </h3>
          <p className="type-secondary [overflow-wrap:anywhere]">{statusDetail}</p>
          {!data.canManage && (firstBlocker || !isComplete) ? (
            <p className="type-secondary text-muted">
              Ask a workspace owner or admin to {adminHandoff}.
            </p>
          ) : null}
        </div>
        {verifyError ? (
          <p className="type-secondary text-danger [overflow-wrap:anywhere]" role="alert">
            {verifyError}
          </p>
        ) : null}
        {check?.status === "success" &&
        checkIsCurrent &&
        !firstBlocker &&
        !verificationNeedsRefresh ? (
          <p className="text-xs text-muted">
            Checked{" "}
            <TimeDisplay initialNow={initialNow} value={check.checkedAt} variant="relative" />.
          </p>
        ) : null}
        {hasCompletedBefore && firstBlocker && data.onboarding.completedAt ? (
          <p className="type-annotation text-muted">
            Last setup completion:{" "}
            <TimeDisplay
              initialNow={initialNow}
              value={data.onboarding.completedAt}
              variant="relative"
            />
            .
          </p>
        ) : null}
      </div>
      <SetupCheckTable
        canManage={data.canManage}
        disabled={isSaving}
        onOpenStep={onSelectStep}
        rows={rows}
        runVerification={runVerification}
      />
      {check ? (
        <Disclosure
          bodyClassName="space-y-2 pb-3"
          className="border-t border-border"
          summary="Last check details"
          summaryClassName="min-h-11"
        >
          <p className="text-[13px] text-muted">
            {checkIsCurrent
              ? "The latest sandbox capability check for the current setup."
              : "The previous sandbox capability check. It doesn’t verify the current setup."}
          </p>
          <dl className="space-y-1 text-[13px] leading-5 text-muted [overflow-wrap:anywhere]">
            <div>
              <dt className="inline font-medium text-foreground">Repository: </dt>
              <dd className="inline" translate="no">
                {checkRepository?.fullName ?? check.githubRepositoryId ?? "Not recorded"}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-foreground">Sandbox: </dt>
              <dd className="inline" translate="no">
                {check.sandboxProvider ? sandboxNames[check.sandboxProvider] : "Not recorded"}
                {check.sandboxVercelProjectId ? ` · ${check.sandboxVercelProjectId}` : ""}
                {check.sandboxConnectionRevision
                  ? ` · revision ${check.sandboxConnectionRevision}`
                  : ""}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-foreground">Agent: </dt>
              <dd className="inline" translate="no">
                {[check.agentProvider, check.agentModel].filter(Boolean).join(" · ") ||
                  "Not recorded"}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-foreground">Checked: </dt>
              <dd className="inline">
                <TimeDisplay initialNow={initialNow} value={check.checkedAt} />
              </dd>
            </div>
          </dl>
          {Object.keys(check.capabilities).length ? (
            <ul aria-label="Capability results" className="divide-y divide-border">
              {Object.entries(check.capabilities).map(([name, result]) => (
                <li className="flex items-start gap-3 py-3" key={name}>
                  {result?.ok ? (
                    <SetupCheck label="Passed" />
                  ) : result?.detail ? (
                    <span className="text-xs text-danger">Failed</span>
                  ) : (
                    <span className="text-xs text-muted">Not recorded</span>
                  )}
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-foreground">
                      {capabilityNames[name as keyof typeof capabilityNames] ?? name}
                    </p>
                    <p className="text-[13px] leading-5 text-muted [overflow-wrap:anywhere]">
                      {sandboxCapabilityDetail(result)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </Disclosure>
      ) : null}
    </form>
  );
}
