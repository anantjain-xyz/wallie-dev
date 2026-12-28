"use client";

import { useState, type ReactNode } from "react";

import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { CheckIcon } from "@/components/shared/icons/check-icon";
import { Button, ButtonAnchor } from "@/components/ui/button";
import type { WorkspaceGitHubRepository } from "@/features/github/data";
import {
  MarkRepositoryReadyDialog,
  RepositoryMetadata,
  RepositorySetupStatus,
  hasCurrentWallieSkills,
  useRepositorySetupActions,
} from "@/features/repositories/repository-setup-controls";
import type { FlashMessage } from "@/features/settings/settings-types";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import { cn } from "@/lib/utils";

import type { RepositoryChecklistItemState } from "./repository-checklist-model";
import type { OnboardingStepProps } from "./types";

const itemStateLabel: Partial<Record<RepositoryChecklistItemState, string>> = {
  attention: "Needs attention",
  done: "Done",
  waiting: "Waiting for merge",
};

function ChecklistGlyph({
  current,
  position,
  state,
}: {
  current: boolean;
  position: number;
  state: RepositoryChecklistItemState;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "mt-0.5 grid size-[22px] shrink-0 place-items-center rounded-full text-xs font-semibold leading-none tabular-nums",
        state === "done" && "bg-success-soft text-success",
        state === "attention" && "bg-warning-soft text-warning",
        state === "waiting" && "border border-warning text-warning",
        (state === "todo" || state === "locked") &&
          (current
            ? "border border-current text-accent"
            : "border border-border-strong text-muted"),
      )}
      data-checklist-state={state}
    >
      {state === "done" ? (
        <CheckIcon className="size-3.5" />
      ) : state === "attention" ? (
        "!"
      ) : (
        position
      )}
    </span>
  );
}

/** One item of the Repository step's checklist: a numbered glyph, a title, a status, a body. */
export function RepositoryChecklistItem({
  children,
  current = false,
  position,
  state,
  summary,
  title,
}: {
  children?: ReactNode;
  current?: boolean;
  position: number;
  state: RepositoryChecklistItemState;
  summary?: ReactNode;
  title: string;
}) {
  const label = itemStateLabel[state];
  return (
    <li
      aria-current={current ? "step" : undefined}
      className="grid grid-cols-[22px_minmax(0,1fr)] gap-x-3 py-5"
      data-checklist-item={title}
    >
      <ChecklistGlyph current={current} position={position} state={state} />
      <div className="min-w-0 space-y-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3
              className={cn(
                "text-[15px] font-semibold leading-6",
                state === "locked" ? "text-muted" : "text-foreground",
              )}
            >
              {title}
            </h3>
            {label ? (
              <span
                className={cn(
                  "text-xs font-medium",
                  state === "done" ? "text-success" : "text-warning",
                )}
              >
                {label}
              </span>
            ) : null}
          </div>
          {summary ? (
            <div className="type-secondary max-w-[68ch] text-muted [overflow-wrap:anywhere]">
              {summary}
            </div>
          ) : null}
        </div>
        {children}
      </div>
    </li>
  );
}

function RepositoryIdentity({ repository }: { repository: WorkspaceGitHubRepository }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <a
        className="rounded-content text-base font-semibold [overflow-wrap:anywhere] hover:text-accent"
        href={repository.htmlUrl}
        rel="noreferrer"
        target="_blank"
      >
        {repository.fullName}
      </a>
      <RepositoryMetadata repository={repository} />
      {repository.description ? (
        <p className="type-secondary text-muted [overflow-wrap:anywhere]">
          {repository.description}
        </p>
      ) : null}
    </div>
  );
}

/** The chosen repository, with Change when there is another one to choose. */
export function SelectedRepositorySummary({
  canChange,
  disabled,
  onChange,
  repository,
}: {
  canChange: boolean;
  disabled: boolean;
  onChange: () => void;
  repository: WorkspaceGitHubRepository;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <RepositoryIdentity repository={repository} />
      {canChange ? (
        <Button className="ui-button shrink-0" disabled={disabled} onClick={onChange} type="button">
          Change
        </Button>
      ) : null}
    </div>
  );
}

/** Every repository the GitHub App can reach, each with its own way to choose it. */
export function RepositoryChoiceList({
  disabled,
  emphasizeChoice,
  onCancel,
  onChoose,
  repositories,
  selectedId,
}: {
  disabled: boolean;
  /** Makes the choice primary: the only repository, when choosing it is the next step. */
  emphasizeChoice: boolean;
  onCancel?: () => void;
  onChoose: (repository: WorkspaceGitHubRepository, trigger: HTMLElement) => void;
  repositories: readonly WorkspaceGitHubRepository[];
  selectedId: string | null;
}) {
  return (
    <div className="space-y-3">
      <ul
        aria-label="Available repositories"
        className="divide-y divide-border rounded-content border border-border"
      >
        {repositories.map((repository) => {
          const selected = repository.id === selectedId;
          return (
            <li
              className={cn(
                "flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between",
                selected && "bg-accent-soft/40",
              )}
              key={repository.id}
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    className="min-w-0 rounded-content text-[15px] font-semibold [overflow-wrap:anywhere] hover:text-accent"
                    href={repository.htmlUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {repository.fullName}
                  </a>
                  <RepositorySetupStatus status={repository.onboarding.status} />
                </div>
                <RepositoryMetadata repository={repository} />
                {repository.description ? (
                  <p className="type-secondary text-muted [overflow-wrap:anywhere]">
                    {repository.description}
                  </p>
                ) : null}
              </div>
              {selected ? (
                <span className="shrink-0 text-[13px] font-medium text-accent">Selected</span>
              ) : (
                <Button
                  aria-label={`Use ${repository.fullName}`}
                  className={cn(
                    "min-h-11 shrink-0",
                    emphasizeChoice ? "ui-button-primary" : "ui-button",
                  )}
                  disabled={disabled}
                  onClick={(event) => onChoose(repository, event.currentTarget)}
                  type="button"
                >
                  Use this repository
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {onCancel ? (
        <button
          className="ui-link-action -ms-2"
          disabled={disabled}
          onClick={onCancel}
          type="button"
        >
          Keep {repositories.find((repository) => repository.id === selectedId)?.fullName}
        </button>
      ) : null}
    </div>
  );
}

export function RepositoryChecklistMessage({ message }: { message: FlashMessage | null }) {
  if (!message) return null;
  return (
    <p
      className={cn(
        "text-[13px] leading-5 [overflow-wrap:anywhere]",
        message.kind === "error" ? "text-danger" : "text-foreground",
      )}
      role={message.kind === "error" ? "alert" : "status"}
    >
      {message.text}
    </p>
  );
}

export function wallieSkillsSummary(repository: WorkspaceGitHubRepository): ReactNode {
  const { onboarding } = repository;
  switch (onboarding.status) {
    case "ready":
      return hasCurrentWallieSkills(onboarding)
        ? "Installed. Wallie’s agent reads these skills on every run."
        : "Installed. A newer version of the Wallie skills is available.";
    case "pr_open":
      return onboarding.setupPrUrl ? (
        <>
          Merge setup pull request
          {onboarding.setupPrNumber ? ` #${onboarding.setupPrNumber}` : ""} in GitHub. You can
          finish setup while it waits; Verify needs it merged.
        </>
      ) : (
        "A setup pull request is recorded, but its link is missing. Find it in GitHub, then check again."
      );
    case "conflict":
      return "Some skill files in the repository differ from Wallie’s. Review them in GitHub, then check again.";
    case "error":
      return "Wallie couldn’t prepare the skills. Check the setup pull request or GitHub access, then try again.";
    default:
      return "Wallie opens a pull request that adds its skill files. You review and merge it; Wallie never merges it.";
  }
}

/**
 * The actions for the selected repository's Wallie skills, one state at a time. Stays mounted
 * while there is nothing to show, because it owns the setup requests.
 */
export function WallieSkillsActions({
  canManage,
  emphasis,
  message,
  onChange,
  onMessage,
  onPendingChange,
  repository,
  workspaceId,
}: {
  canManage: boolean;
  emphasis: "prepare" | null;
  message: FlashMessage | null;
  onChange: OnboardingStepProps["onRepositoryOnboardingChange"];
  onMessage: (message: FlashMessage | null) => void;
  onPendingChange: (pending: boolean) => void;
  repository: WorkspaceGitHubRepository;
  workspaceId: string;
}) {
  const [confirmManual, setConfirmManual] = useState(false);
  const actions = useRepositorySetupActions({
    onChange,
    onConfirmedReady: () => setConfirmManual(false),
    onPendingChange,
    setMessage: onMessage,
    workspaceId,
  });
  const { onboarding } = repository;
  const disabled = !canManage || repository.isArchived || actions.busy;
  const status = onboarding.status;
  const skillsCurrent = hasCurrentWallieSkills(onboarding);
  if (status === "ready" && skillsCurrent && !message) return null;

  const prepareLabel =
    status === "ready"
      ? "Update skills"
      : status === "pr_open" || status === "conflict"
        ? "Check again"
        : status === "error"
          ? "Try again"
          : "Prepare Wallie skills";
  const prepareButton =
    status === "ready" && skillsCurrent ? null : (
      <Button
        className={emphasis === "prepare" ? "ui-button-primary" : "ui-button"}
        disabled={disabled}
        onClick={() => void actions.prepare(repository.id)}
        type="button"
      >
        {actions.preparing
          ? status === "pr_open" || status === "conflict"
            ? "Checking…"
            : "Checking skill files…"
          : prepareLabel}
      </Button>
    );
  const reviewLink = onboarding.setupPrUrl ? (
    <ButtonAnchor
      className="ui-button inline-flex items-center gap-1.5"
      href={onboarding.setupPrUrl}
      rel="noreferrer"
      target="_blank"
    >
      Review pull request
      <ArrowUpRightIcon className="size-3.5" />
      <span className="sr-only">(opens GitHub)</span>
    </ButtonAnchor>
  ) : null;
  const markReady =
    status === "not_set_up" || status === "conflict" || status === "error" ? (
      <MarkRepositoryReadyDialog
        disabled={!canManage || repository.isArchived}
        error={actions.markReadyError}
        onConfirm={() => void actions.markReady(repository.id)}
        onOpenChange={setConfirmManual}
        open={confirmManual}
        pending={actions.markingReady}
        repositoryName={repository.fullName}
        trigger={
          <button className="ui-link-action" disabled={disabled} type="button">
            Skills already installed? Mark ready
          </button>
        }
      />
    ) : null;

  return (
    <div className="space-y-3">
      {status === "conflict" && onboarding.conflictReport.length > 0 ? (
        <ul className="space-y-1 rounded-content border border-warning/20 bg-warning-soft px-3 py-2 text-xs leading-5 text-warning">
          {onboarding.conflictReport.map((conflict) => (
            <li key={conflict.path}>
              <span className="font-mono [overflow-wrap:anywhere]">{conflict.path}</span>:{" "}
              {conflict.reason === "github_read_failed"
                ? "Wallie couldn’t read this file."
                : "This file differs from the Wallie version."}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 [&>a]:min-h-11 [&>button]:min-h-11">
        {status === "pr_open" ? (
          <>
            {reviewLink}
            {prepareButton}
          </>
        ) : (
          <>
            {prepareButton}
            {reviewLink}
          </>
        )}
        {markReady}
      </div>
      <RepositoryChecklistMessage message={message} />
    </div>
  );
}

function CommandValue({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-3 px-3 py-2">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd
        className={cn(
          "text-[13px] [overflow-wrap:anywhere]",
          value ? "font-mono text-foreground" : "text-muted",
        )}
      >
        {value ?? "Not set"}
      </dd>
    </div>
  );
}

/** Saved setup commands, read-only until Edit. */
export function SetupCommandsSummary({
  disabled,
  message,
  onEdit,
  profile,
}: {
  disabled: boolean;
  message: FlashMessage | null;
  onEdit: () => void;
  profile: RepositoryProfileState;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <dl className="min-w-0 flex-1 divide-y divide-border rounded-content border border-border">
          <CommandValue label="Install" value={profile.installCommand} />
          <CommandValue label="Build" value={profile.buildCommand} />
          <CommandValue label="Test" value={profile.testCommand} />
        </dl>
        <Button
          className="ui-button min-h-11 shrink-0"
          disabled={disabled}
          onClick={onEdit}
          type="button"
        >
          Edit
        </Button>
      </div>
      <RepositoryChecklistMessage message={message} />
    </div>
  );
}
