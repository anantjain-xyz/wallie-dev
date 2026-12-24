"use client";

import { useState, type ReactElement } from "react";
import { ArchiveIcon } from "@/components/shared/icons/archive-icon";
import { BranchIcon } from "@/components/shared/icons/branch-icon";
import { CodeIcon } from "@/components/shared/icons/code-icon";
import { GlobeIcon } from "@/components/shared/icons/globe-icon";
import { LockIcon } from "@/components/shared/icons/lock-icon";
import { Button, ButtonAnchor } from "@/components/ui/button";
import { Status, type StatusValue } from "@/components/ui/status";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import type { WorkspaceGitHubRepository } from "@/features/github/data";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  CURRENT_WALLIE_SKILL_VERSION,
  REPOSITORY_SETUP_PR_RESULT_HEADER,
} from "@/lib/repo-onboarding/contracts";
import type {
  RepositoryOnboardingResponse,
  RepositoryOnboardingState,
  RepositoryOnboardingStatus,
} from "@/lib/repo-onboarding/contracts";

type RepositorySetupControlsProps = {
  canManage: boolean;
  onChange: (repositoryId: string, onboarding: RepositoryOnboardingState) => void;
  onPendingChange?: (pending: boolean) => void;
  repository: WorkspaceGitHubRepository;
  setMessage?: (message: FlashMessage | null) => void;
  showManualSetupComplete?: boolean;
  workspaceId: string;
};

function noopMessage() {
  return undefined;
}

function RepoPropertyIcon({
  type,
}: {
  type: "archived" | "branch" | "language" | "private" | "public";
}) {
  const className = "h-3.5 w-3.5 text-muted";

  if (type === "language") return <CodeIcon className={className} />;
  if (type === "branch") return <BranchIcon className={className} />;
  if (type === "archived") return <ArchiveIcon className={className} />;
  if (type === "private") return <LockIcon className={className} />;
  return <GlobeIcon className={className} />;
}

function RepositoryProperty({
  icon,
  label,
  monospace = false,
  value,
}: {
  icon: "archived" | "branch" | "language" | "private" | "public";
  label: string;
  monospace?: boolean;
  value: string;
}) {
  return (
    <div aria-label={`${label}: ${value}`} className="inline-flex min-w-0 items-center gap-1.5">
      <dt className="sr-only">{label}</dt>
      <span aria-hidden="true">
        <RepoPropertyIcon type={icon} />
      </span>
      <dd
        className={`min-w-0 break-words text-[13px] font-medium leading-5 text-foreground${monospace ? " font-mono" : ""}`}
      >
        {value}
      </dd>
    </div>
  );
}

export function RepositoryMetadata({ repository }: { repository: WorkspaceGitHubRepository }) {
  return (
    <dl className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {repository.defaultProgrammingLanguage ? (
        <RepositoryProperty
          icon="language"
          label="Language"
          value={repository.defaultProgrammingLanguage}
        />
      ) : null}
      {repository.defaultBranch ? (
        <RepositoryProperty
          icon="branch"
          label="Default branch"
          monospace
          value={repository.defaultBranch}
        />
      ) : null}
      <RepositoryProperty
        icon={repository.isPrivate ? "private" : "public"}
        label="Visibility"
        value={repository.isPrivate ? "Private" : "Public"}
      />
      {repository.isArchived ? (
        <RepositoryProperty icon="archived" label="Status" value="Archived" />
      ) : null}
    </dl>
  );
}

const repositoryOnboardingStatuses = {
  conflict: { label: "Conflict", value: "needs_attention" },
  error: { label: "Error", value: "blocked" },
  not_set_up: { label: "Not set up", value: "not_started" },
  pr_open: { label: "Setup PR open", value: "awaiting_review" },
  ready: { label: "Ready", value: "healthy" },
} satisfies Record<RepositoryOnboardingStatus, { label: string; value: StatusValue }>;

export function hasCurrentWallieSkills(onboarding: RepositoryOnboardingState): boolean {
  return (
    onboarding.status === "ready" &&
    onboarding.installedSkillVersion === CURRENT_WALLIE_SKILL_VERSION
  );
}

export function RepositorySetupStatus({ status }: { status: RepositoryOnboardingStatus }) {
  if (status === "ready") return null;
  const definition = repositoryOnboardingStatuses[status];
  return <Status label={definition?.label} value={definition?.value as StatusValue} />;
}

export function mergeRepositoryOnboardingState(
  repositories: readonly WorkspaceGitHubRepository[],
  repositoryId: string,
  onboarding: RepositoryOnboardingState,
): WorkspaceGitHubRepository[] {
  return repositories.map((repository) =>
    repository.id === repositoryId ? { ...repository, onboarding } : repository,
  );
}

export function RepositorySetupMessages({ repository }: { repository: WorkspaceGitHubRepository }) {
  return (
    <>
      {repository.onboarding.status === "conflict" ? (
        <div className="rounded-content border border-warning/20 bg-warning-soft px-3 py-2 text-xs leading-5 text-warning">
          <p className="font-semibold">
            Review the listed skill files in GitHub, then retry setup.
          </p>
          <ul className="mt-1 space-y-1">
            {repository.onboarding.conflictReport.map((conflict) => (
              <li key={conflict.path}>
                <span className="font-mono [overflow-wrap:anywhere]">{conflict.path}</span>:{" "}
                {conflict.reason === "github_read_failed"
                  ? "Wallie couldn’t read this file."
                  : "This file differs from the Wallie version."}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {repository.onboarding.status === "error" ? (
        <p className="text-xs leading-5 text-danger">
          Check the setup pull request or GitHub access, then try again.
        </p>
      ) : null}
    </>
  );
}

const setupKnownErrors = {
  "Repository not found.": "This repository isn’t available. Choose another repository.",
  "Wallie setup is unavailable for archived repositories.":
    "Archived repositories can’t be used for setup. Choose an active repository.",
  "GitHub installation not found for repository.":
    "This repository’s GitHub installation isn’t available. Check the workspace’s GitHub connection.",
};

export function repositorySetupReceipt(
  onboarding: RepositoryOnboardingState,
  prResult: string | null,
) {
  if (onboarding.status === "ready") {
    return hasCurrentWallieSkills(onboarding)
      ? "Repository already has the current Wallie skills."
      : "Repository setup is marked ready.";
  }
  if (onboarding.status !== "pr_open") return null;
  if (!onboarding.setupPrUrl)
    return "A setup pull request is recorded. Check GitHub before retrying.";
  if (prResult === "created") return "Setup pull request opened. Review it in GitHub.";
  if (prResult === "existing") return "Existing setup pull request is open. Review it in GitHub.";
  return "Setup pull request ready for review.";
}

/**
 * The two repository skill actions, shared by Settings and the onboarding checklist:
 * `prepare` checks the skill files and opens (or re-checks) the setup pull request, and
 * `markReady` records a manual installation.
 */
export function useRepositorySetupActions({
  onChange,
  onConfirmedReady,
  onPendingChange,
  setMessage = noopMessage,
  workspaceId,
}: {
  onChange: (repositoryId: string, onboarding: RepositoryOnboardingState) => void;
  onConfirmedReady?: () => void;
  onPendingChange?: (pending: boolean) => void;
  setMessage?: (message: FlashMessage | null) => void;
  workspaceId: string;
}) {
  const startOnboarding = useApiAction<RepositoryOnboardingResponse, [repositoryId: string]>({
    call: (repositoryId) =>
      fetch(`/api/workspaces/${workspaceId}/repositories/${repositoryId}/onboarding`, {
        method: "POST",
      }),
    errorText: "Couldn’t prepare Wallie skills. Check GitHub access and try again.",
    safeError: {
      messages: setupKnownErrors,
      unconfirmed:
        "Couldn’t confirm repository setup. Check GitHub for a setup pull request before trying again.",
    },
    onSuccess: (payload, [repositoryId], response) => {
      if (payload.onboarding?.githubRepositoryId !== repositoryId)
        throw new Error("Missing repository setup");
      onChange(repositoryId, payload.onboarding);
      const message = repositorySetupReceipt(
        payload.onboarding,
        response.headers.get(REPOSITORY_SETUP_PR_RESULT_HEADER),
      );
      if (message) setMessage({ kind: "success", text: message });
    },
    setFlashMessage: setMessage,
  });

  const markOnboardingReady = useApiAction<RepositoryOnboardingResponse, [repositoryId: string]>({
    call: (repositoryId) =>
      fetch(`/api/workspaces/${workspaceId}/repositories/${repositoryId}/onboarding`, {
        body: JSON.stringify({ action: "mark_ready" }),
        headers: {
          "Content-Type": "application/json",
        },
        method: "PATCH",
      }),
    errorText: "Couldn’t mark the repository ready. Try again.",
    safeError: {
      messages: setupKnownErrors,
      unconfirmed: "Couldn’t confirm the repository was marked ready. Refresh before trying again.",
    },
    onSuccess: (payload, [repositoryId]) => {
      if (
        payload.onboarding?.githubRepositoryId !== repositoryId ||
        payload.onboarding.status !== "ready"
      ) {
        throw new Error("Missing manual setup confirmation");
      }
      onConfirmedReady?.();
      onChange(repositoryId, payload.onboarding);
    },
    setFlashMessage: setMessage,
    successText: "Repository marked ready for Wallie.",
  });

  const busy = startOnboarding.isBusy || markOnboardingReady.isBusy;
  async function run(action: typeof startOnboarding.run, repositoryId: string) {
    if (busy) return;
    setMessage(null);
    onPendingChange?.(true);
    try {
      await action(repositoryId);
    } finally {
      onPendingChange?.(false);
    }
  }

  return {
    busy,
    markReady: (repositoryId: string) => run(markOnboardingReady.run, repositoryId),
    markReadyError:
      markOnboardingReady.feedback.status === "error" ? markOnboardingReady.feedback.message : null,
    markingReady: markOnboardingReady.isBusy,
    prepare: (repositoryId: string) => run(startOnboarding.run, repositoryId),
    preparing: startOnboarding.isBusy,
  };
}

/** Confirms a manual skill installation; `trigger` opens it. */
export function MarkRepositoryReadyDialog({
  disabled,
  error,
  onConfirm,
  onOpenChange,
  open,
  pending,
  repositoryName,
  trigger,
}: {
  disabled: boolean;
  error: string | null;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pending: boolean;
  repositoryName: string;
  trigger: ReactElement;
}) {
  return (
    <DestructiveConfirmationDialog
      actionDisabled={disabled}
      actionLabel="Mark ready"
      cancelLabel="Keep reviewing"
      description="Only continue if the Wallie skills are already installed. Wallie won’t check the files or merge a setup pull request."
      errorMessage={error}
      onConfirm={onConfirm}
      onOpenChange={onOpenChange}
      open={open}
      pending={pending}
      pendingLabel="Marking ready…"
      title={<span className="[overflow-wrap:anywhere]">Mark {repositoryName} ready?</span>}
      trigger={trigger}
    />
  );
}

export function RepositorySetupControls({
  canManage,
  onChange,
  onPendingChange,
  repository,
  setMessage = noopMessage,
  showManualSetupComplete = true,
  workspaceId,
}: RepositorySetupControlsProps) {
  const [confirmManual, setConfirmManual] = useState(false);
  const actions = useRepositorySetupActions({
    onChange,
    onConfirmedReady: () => setConfirmManual(false),
    onPendingChange,
    setMessage,
    workspaceId,
  });

  const setupSkillsAreCurrent = hasCurrentWallieSkills(repository.onboarding);
  const showInstallSkillsAction =
    repository.onboarding.status !== "ready" || !setupSkillsAreCurrent;
  const showManualSetupAction = showManualSetupComplete && repository.onboarding.status !== "ready";
  const setupActionBusy = actions.busy;

  return (
    <>
      {repository.onboarding.setupPrUrl ? (
        <ButtonAnchor
          className="ui-button"
          href={repository.onboarding.setupPrUrl}
          rel="noreferrer"
          target="_blank"
        >
          Review setup pull request
        </ButtonAnchor>
      ) : null}
      {showInstallSkillsAction ? (
        <div className="flex w-full flex-wrap items-center gap-2.5">
          {canManage && !repository.isArchived ? (
            <p className="type-secondary max-w-[64ch] text-muted">
              Wallie checks the skill files and may open a setup pull request. It won’t merge it.
            </p>
          ) : null}
          <Button
            className="ui-button-primary"
            disabled={!canManage || repository.isArchived || setupActionBusy}
            onClick={() => void actions.prepare(repository.id)}
            type="button"
          >
            {actions.preparing
              ? "Checking skill files…"
              : repository.onboarding.status === "ready"
                ? "Update skills"
                : "Prepare Wallie skills"}
          </Button>
        </div>
      ) : null}
      {showManualSetupAction ? (
        <MarkRepositoryReadyDialog
          disabled={!canManage || repository.isArchived}
          error={actions.markReadyError}
          onConfirm={() => void actions.markReady(repository.id)}
          onOpenChange={setConfirmManual}
          open={confirmManual}
          pending={actions.markingReady}
          repositoryName={repository.fullName}
          trigger={
            <Button
              className="ui-button"
              disabled={!canManage || repository.isArchived || setupActionBusy}
              type="button"
            >
              Confirm manual installation
            </Button>
          }
        />
      ) : null}
    </>
  );
}
