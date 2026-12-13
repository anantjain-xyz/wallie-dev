"use client";

import { useRef, useState } from "react";

import type { WorkspaceGitHubData, WorkspaceGitHubRepository } from "@/features/github/data";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import styles from "@/features/onboarding/onboarding-worksheet.module.css";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { useReportStepDraft } from "@/features/onboarding/use-report-step-draft";
import { onboardingWorkspaceActionError } from "@/features/onboarding/verification-presentation";
import {
  RepositoryProfileEditor,
  RepositorySwitchDialog,
} from "@/features/repository-profile/repository-profile-editor";
import {
  hasCurrentWallieSkills,
  RepositoryMetadata,
  RepositorySetupControls,
  RepositorySetupMessages,
  repositorySetupCanAdvance,
  RepositorySetupStatus,
} from "@/features/repositories/repository-setup-controls";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";
import { cn } from "@/lib/utils";

import { repositoryStepActionState } from "./action-states";
import type { OnboardingStepProps } from "./types";

export default function RepositoryAnalysisStep({
  data,
  isSaving,
  onCompleteStep,
  onDataChange,
  onDraftStateChange,
  onRepositoryOnboardingChange,
  onRepositorySetupMessage,
  onSelectStep,
  onSelectGithubRepository,
  onStepActionStateChange,
}: OnboardingStepProps) {
  useReportStepActionState(onStepActionStateChange, repositoryStepActionState(data));
  const selectedRepository = selectedRepositoryFromData(data);
  const [profileAction, setProfileAction] = useState<"analyzing" | "saving" | "selecting" | null>(
    null,
  );
  const [setupPendingId, setSetupPendingId] = useState<string | null>(null);
  const [switchRequest, setSwitchRequest] = useState<(() => void) | null>(null);
  const switchFocusRef = useRef<HTMLElement | null>(null);
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileDraft, setProfileDraft] = useState<RepositoryProfileState | null>(() =>
    initialProfileDraft(selectedRepository, data.github.primaryProfile),
  );
  const [profileError, setProfileError] = useState<string | null>(null);
  const selectedRepositoryIdRef = useRef(selectedRepository?.id ?? null);
  selectedRepositoryIdRef.current = selectedRepository?.id ?? null;
  const profileAnalyzing = profileAction === "analyzing";
  const profileSaving = profileAction === "saving";
  const repositories = data.github.repositories.filter((repository) => !repository.isArchived);
  const profileBusy = profileAction !== null;
  const hasUnsavedProfile = profileDirty || Boolean(profileDraft && !profileDraft.id);

  useReportStepDraft(onDraftStateChange, {
    dirty: hasUnsavedProfile,
    pending: profileBusy || setupPendingId !== null,
  });

  async function selectRepository(repository: WorkspaceGitHubRepository) {
    const selected = await onSelectGithubRepository(repository);
    if (!selected) return false;
    selectedRepositoryIdRef.current = repository.id;
    setProfileDraft(repository.profile ?? null);
    setProfileDirty(false);
    setProfileError(null);
    return true;
  }

  async function inferRepositoryProfile(repository: WorkspaceGitHubRepository) {
    selectedRepositoryIdRef.current = repository.id;
    setProfileError(null);
    setProfileAction("analyzing");

    const fallback =
      profileDraft?.githubRepositoryId === repository.id
        ? "Couldn’t analyze the repository. Try again or enter its setup commands."
        : "Couldn’t analyze the repository. Check access and try again.";
    try {
      const response = await fetch(
        `/api/workspaces/${data.workspace.id}/repositories/${repository.id}/inference`,
        { method: "POST" },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setProfileError(onboardingWorkspaceActionError(response.status, body) ?? fallback);
        return;
      }
      const body = (await response.json()) as { profile: RepositoryProfileState };
      if (body.profile?.githubRepositoryId !== repository.id) throw new Error("Missing analysis");
      if (selectedRepositoryIdRef.current === repository.id) {
        setProfileDraft(body.profile);
        setProfileDirty(false);
      }
    } catch {
      if (selectedRepositoryIdRef.current === repository.id) {
        setProfileError(fallback);
      }
    } finally {
      setProfileAction(null);
    }
  }

  function requestRepository(repository: WorkspaceGitHubRepository, trigger: HTMLElement) {
    if (profileBusy || setupPendingId || isSaving) return;
    const previousId =
      data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
    const action = async () => {
      if (selectedRepository?.id !== repository.id) {
        setProfileAction("selecting");
        const selected = await selectRepository(repository);
        if (!selected || repository.profile) {
          setProfileAction(null);
          return;
        }
      } else if (repository.profile) {
        setProfileDraft(repository.profile);
        return;
      }
      await inferRepositoryProfile(repository);
    };
    if (previousId && previousId !== repository.id) {
      switchFocusRef.current = trigger;
      setSwitchRequest(() => () => void action());
    } else {
      void action();
    }
  }

  async function saveRepositoryProfile() {
    const repositoryId = selectedRepositoryIdRef.current;
    if (
      !profileDraft ||
      profileDraft.githubRepositoryId !== repositoryId ||
      profileAction ||
      setupPendingId
    )
      return;
    setProfileAction("saving");
    setProfileError(null);

    const fallback = "Couldn’t save the repository profile. Try again.";
    try {
      const response = await fetch(`/api/workspaces/${data.workspace.id}/repository-profile`, {
        body: JSON.stringify({
          buildCommand: profileDraft.buildCommand,
          envKeySuggestions: profileDraft.envKeySuggestions,
          frameworkHints: profileDraft.frameworkHints,
          githubRepositoryId: repositoryId,
          inferenceConfidence: profileDirty ? "manual" : profileDraft.inferenceConfidence,
          inferenceSources: profileDraft.inferenceSources,
          installCommand: profileDraft.installCommand,
          languageHints: profileDraft.languageHints,
          packageManager: profileDraft.packageManager,
          setupNotes: profileDraft.setupNotes,
          testCommand: profileDraft.testCommand,
        }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setProfileError(onboardingWorkspaceActionError(response.status, body) ?? fallback);
        return;
      }
      const body = (await response.json()) as {
        latestSandboxCapabilityCheck: SandboxCapabilityCheckState | null;
        profile: RepositoryProfileState;
      };
      if (
        body.profile?.githubRepositoryId !== repositoryId ||
        !("latestSandboxCapabilityCheck" in body)
      ) {
        throw new Error("Missing saved profile");
      }
      onDataChange((currentData) =>
        applySavedRepositoryProfileToData(
          currentData,
          body.profile,
          body.latestSandboxCapabilityCheck,
        ),
      );
      if (selectedRepositoryIdRef.current === repositoryId) {
        setProfileDraft(body.profile);
        setProfileDirty(false);
      }
      if (
        selectedRepository?.id === repositoryId &&
        repositorySetupCanAdvance(selectedRepository.onboarding.status)
      ) {
        await onCompleteStep("repository-profile", "Repository profile saved.");
      } else {
        onRepositorySetupMessage({ kind: "success", text: "Repository profile saved." });
      }
    } catch {
      setProfileError(fallback);
    } finally {
      setProfileAction(null);
    }
  }

  if (repositories.length === 0) {
    return (
      <div className="border-y border-border py-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[13px] leading-5 text-muted">
            No repositories are available for setup. Check access in the GitHub step, then refresh
            repositories.
          </p>
          <button
            className="ui-button-primary min-h-11 shrink-0 self-start"
            onClick={() => onSelectStep("github")}
            type="button"
          >
            Go to GitHub setup
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <ul
        aria-label="Available repositories"
        className="divide-y divide-border border-y border-border"
      >
        {repositories.map((repository) => {
          const selected = selectedRepository?.id === repository.id;
          const showProfileEditor = selected && profileDraft?.githubRepositoryId === repository.id;
          const rowProfileBusy = selected && (profileAnalyzing || profileSaving);
          const showSetupControls =
            Boolean(repository.onboarding.setupPrUrl) ||
            repository.onboarding.status !== "ready" ||
            !hasCurrentWallieSkills(repository.onboarding);
          const showProfileAction =
            repository.onboarding.status === "ready" && !showProfileEditor && !rowProfileBusy;
          const showActionRow = showSetupControls || showProfileAction;
          const hasOpenPullRequest =
            repository.onboarding.status === "pr_open" && Boolean(repository.onboarding.setupPrUrl);

          return (
            <li
              className={cn(
                "space-y-3 py-4",
                selected && "border-l-2 border-l-accent pl-3 sm:pl-4",
              )}
              key={repository.id}
            >
              <div className="grid gap-3 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:gap-x-6">
                <div className="min-w-0 space-y-1.5">
                  {selected ? <p className="type-label text-muted">Selected repository</p> : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      className="min-w-0 rounded-content text-base font-semibold [overflow-wrap:anywhere] hover:text-accent"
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

                {showActionRow ? (
                  <div
                    className={cn(
                      "flex flex-wrap items-center gap-2 [&>a]:min-h-11 [&>button]:min-h-11",
                      (!selected || hasOpenPullRequest || showProfileEditor) &&
                        styles.repositorySecondary,
                      hasOpenPullRequest && selected && styles.repositoryOpenPullRequest,
                    )}
                  >
                    {showSetupControls ? (
                      <RepositorySetupControls
                        canManage={
                          data.canManage &&
                          !isSaving &&
                          !profileBusy &&
                          (!setupPendingId || setupPendingId === repository.id)
                        }
                        onChange={onRepositoryOnboardingChange}
                        onPendingChange={(pending) =>
                          setSetupPendingId(pending ? repository.id : null)
                        }
                        repository={repository}
                        setMessage={onRepositorySetupMessage}
                        workspaceId={data.workspace.id}
                      />
                    ) : null}
                    {showProfileAction ? (
                      <button
                        className={repository.profile ? "ui-button" : "ui-button-primary"}
                        disabled={
                          !data.canManage || isSaving || profileBusy || Boolean(setupPendingId)
                        }
                        onClick={(event) => requestRepository(repository, event.currentTarget)}
                        type="button"
                      >
                        {repository.profile ? "Edit repository profile" : "Analyze repository"}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {selected && profileError ? (
                <div
                  className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
                  role="alert"
                >
                  {profileError}
                </div>
              ) : null}
              <RepositorySetupMessages repository={repository} />
              {showProfileEditor && profileDraft ? (
                <RepositoryProfileEditor
                  canManage={data.canManage && !isSaving && !setupPendingId}
                  dirty={hasUnsavedProfile}
                  isAnalyzing={profileAnalyzing}
                  isSaving={profileSaving}
                  onChange={(profile, dirty = false) => {
                    setProfileDraft(profile);
                    setProfileDirty(dirty);
                  }}
                  onInfer={() => void inferRepositoryProfile(repository)}
                  onSave={() => void saveRepositoryProfile()}
                  profile={profileDraft}
                />
              ) : selected && profileAnalyzing ? (
                <div className="py-2 text-[13px] text-muted">Analyzing repository…</div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <RepositorySwitchDialog
        dirty={hasUnsavedProfile}
        onConfirm={() => {
          setSwitchRequest(null);
          switchRequest?.();
        }}
        onOpenChange={(open) => {
          if (!open) setSwitchRequest(null);
        }}
        open={switchRequest !== null}
        restoreFocusRef={switchFocusRef}
      />
    </>
  );
}

function applySavedRepositoryProfileToData(
  currentData: WorkspaceOnboardingData,
  profile: RepositoryProfileState,
  latestSandboxCapabilityCheck: SandboxCapabilityCheckState | null,
): WorkspaceOnboardingData {
  const github: WorkspaceGitHubData = {
    ...currentData.github,
    primaryProfile: profile,
    repositories: currentData.github.repositories.map((repository) => ({
      ...repository,
      profile:
        repository.id === profile.githubRepositoryId
          ? profile
          : repository.profile
            ? { ...repository.profile, isPrimary: false }
            : null,
    })),
  };
  return {
    ...currentData,
    github,
    setupHealth: {
      ...currentData.setupHealth,
      latestSandboxCapabilityCheck,
      ...buildRepositorySetupHealth(github, currentData.onboarding.selectedGithubRepositoryId),
    },
  };
}

function selectedRepositoryFromData(data: WorkspaceOnboardingData) {
  const selectedRepositoryId =
    data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
  if (!selectedRepositoryId) return null;
  return (
    data.github.repositories.find((repository) => repository.id === selectedRepositoryId) ?? null
  );
}

function initialProfileDraft(
  selectedRepository: WorkspaceGitHubRepository | null,
  primaryProfile: RepositoryProfileState | null,
) {
  if (!selectedRepository) return null;
  if (selectedRepository.profile) return selectedRepository.profile;
  if (primaryProfile?.githubRepositoryId === selectedRepository.id) return primaryProfile;
  return null;
}
