"use client";

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { buildOnboardingRepositorySelectionPatch } from "@/features/onboarding/flow";
import { reduceOnboardingMutationData } from "@/features/onboarding/mutation-reducer";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import {
  onboardingProgressConflict,
  onboardingWorkspaceActionError,
} from "@/features/onboarding/verification-presentation";
import {
  RepositoryProfileEditor,
  RepositorySwitchDialog,
} from "@/features/repository-profile/repository-profile-editor";
import { notifySessionRepositoriesChanged } from "@/features/sessions/session-repository-cache-events";
import {
  mergeRepositoryOnboardingState,
  hasCurrentWallieSkills,
  RepositoryMetadata,
  RepositorySetupControls,
  RepositorySetupMessages,
  RepositorySetupStatus,
} from "@/features/repositories/repository-setup-controls";
import { ConnectionEvidence } from "@/features/settings/connection-evidence";
import type { SettingsPageData } from "@/features/settings/data";
import type { FlashMessage } from "@/features/settings/settings-types";
import { Section } from "@/features/settings/settings-ui";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import type {
  WorkspaceOnboardingConflictResponse,
  WorkspaceOnboardingMutationDelta,
  WorkspaceOnboardingMutationErrorResponse,
  WorkspaceOnboardingUpdatePayload,
} from "@/lib/onboarding/contracts";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import type { RepositoryOnboardingState } from "@/lib/repo-onboarding/contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";

type RepositoryAnalysisSectionProps = {
  data: SettingsPageData;
  setData: Dispatch<SetStateAction<SettingsPageData>>;
  setFlashMessage: (message: FlashMessage | null) => void;
};

type ProfileAction = "analyzing" | "saving" | "selecting" | null;

function selectedRepositoryFromData(data: SettingsPageData) {
  const selectedRepositoryId =
    data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
  if (!selectedRepositoryId) return null;
  return (
    data.github.repositories.find((repository) => repository.id === selectedRepositoryId) ?? null
  );
}

function initialProfileDraft(data: SettingsPageData): RepositoryProfileState | null {
  const selectedRepository = selectedRepositoryFromData(data);
  if (selectedRepository?.profile) return selectedRepository.profile;
  if (
    selectedRepository &&
    data.github.primaryProfile?.githubRepositoryId === selectedRepository.id
  ) {
    return data.github.primaryProfile;
  }
  return null;
}

export function reduceSettingsOnboardingMutationData(
  current: SettingsPageData,
  response: WorkspaceOnboardingMutationDelta | WorkspaceOnboardingConflictResponse,
): SettingsPageData {
  const next = reduceOnboardingMutationData(current, response);
  return {
    ...next,
    latestSandboxCapabilityCheck: next.setupHealth.latestSandboxCapabilityCheck,
  };
}

export function buildSettingsRepositorySelectionMutation(
  onboarding: SettingsPageData["onboarding"],
  changes: WorkspaceOnboardingUpdatePayload,
) {
  return {
    action: "repository-selection" as const,
    changes,
    expectedUpdatedAt: onboarding.updatedAt,
    step: "repository" as const,
  };
}

function applySavedRepositoryProfile(
  current: SettingsPageData,
  profile: RepositoryProfileState,
  latestSandboxCapabilityCheck: SandboxCapabilityCheckState | null,
): SettingsPageData {
  const github = {
    ...current.github,
    primaryProfile: profile,
    repositories: current.github.repositories.map((repository) => ({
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
    ...current,
    github,
    latestSandboxCapabilityCheck,
    setupHealth: {
      ...current.setupHealth,
      ...buildRepositorySetupHealth(github, current.onboarding.selectedGithubRepositoryId),
      latestSandboxCapabilityCheck,
    },
  };
}

function applyRepositoryOnboarding(
  current: SettingsPageData,
  repositoryId: string,
  onboarding: RepositoryOnboardingState,
): SettingsPageData {
  const github = {
    ...current.github,
    repositories: mergeRepositoryOnboardingState(
      current.github.repositories,
      repositoryId,
      onboarding,
    ),
  };

  return {
    ...current,
    github,
    setupHealth: {
      ...current.setupHealth,
      ...buildRepositorySetupHealth(github, current.onboarding.selectedGithubRepositoryId),
    },
  };
}

export function RepositoryAnalysisSection({
  data,
  setData,
  setFlashMessage,
}: RepositoryAnalysisSectionProps) {
  const selectableRepositories = data.github.repositories.filter(
    (repository) => !repository.isArchived,
  );
  const selectedRepository = selectedRepositoryFromData(data);
  const [profileDraft, setProfileDraft] = useState<RepositoryProfileState | null>(() =>
    initialProfileDraft(data),
  );
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileAction, setProfileAction] = useState<ProfileAction>(null);
  const [switchRequest, setSwitchRequest] = useState<{
    run: () => void;
    discardsDraft: boolean;
  } | null>(null);
  const switchFocusRef = useRef<HTMLElement | null>(null);
  const profileActionRef = useRef<ProfileAction>(null);
  const activeRepositoryRef = useRef(selectedRepository?.id ?? null);
  const selectedRepositoryId = selectedRepository?.id ?? null;
  const profileBusy = profileAction !== null;
  const hasUnsavedProfile = profileDirty || Boolean(profileDraft && !profileDraft.id);

  useEffect(() => {
    if (!hasUnsavedProfile && !profileBusy) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [hasUnsavedProfile, profileBusy]);

  function beginProfileAction(action: Exclude<ProfileAction, null>) {
    if (profileActionRef.current) return false;
    profileActionRef.current = action;
    setProfileAction(action);
    return true;
  }

  function finishProfileAction() {
    profileActionRef.current = null;
    setProfileAction(null);
  }

  function updateProfileDraft(nextProfile: RepositoryProfileState, dirty = false) {
    setProfileDraft(nextProfile);
    setProfileDirty(dirty);
  }

  async function selectRepository(repositoryId: string): Promise<boolean> {
    const repository = data.github.repositories.find((candidate) => candidate.id === repositoryId);
    if (!repository || !beginProfileAction("selecting")) return false;

    setProfileError(null);
    activeRepositoryRef.current = repository.id;

    const patch = buildOnboardingRepositorySelectionPatch(
      data.onboarding,
      repository.id,
      selectedRepositoryFromData(data)?.id ?? null,
    );
    const selectionError = "Couldn’t change the repository. Try again.";

    try {
      if (patch) {
        const response = await fetch(`/api/workspaces/${data.workspace.id}/onboarding`, {
          body: JSON.stringify(buildSettingsRepositorySelectionMutation(data.onboarding, patch)),
          headers: { "content-type": "application/json" },
          method: "PATCH",
        });
        const body = (await response.json().catch(() => null)) as
          | WorkspaceOnboardingConflictResponse
          | WorkspaceOnboardingMutationDelta
          | WorkspaceOnboardingMutationErrorResponse
          | null;

        if (body?.kind === "onboarding-conflict") {
          setData((current) => reduceSettingsOnboardingMutationData(current, body));
          setProfileError(onboardingProgressConflict);
          return false;
        }

        if (!response.ok || body?.kind !== "onboarding-mutation") {
          setProfileError(onboardingWorkspaceActionError(response.status, body) ?? selectionError);
          return false;
        }

        setData((current) => reduceSettingsOnboardingMutationData(current, body));
        notifySessionRepositoriesChanged(data.workspace.id);
      }
      if (!hasUnsavedProfile || profileDraft?.githubRepositoryId !== repository.id) {
        setProfileDraft(repository.profile ?? null);
        setProfileDirty(false);
      }
      return true;
    } catch {
      setProfileError(selectionError);
      return false;
    } finally {
      if (activeRepositoryRef.current === repository.id) {
        finishProfileAction();
      }
    }
  }

  async function inferRepositoryProfile(
    repository: SettingsPageData["github"]["repositories"][number],
  ) {
    if (!beginProfileAction("analyzing")) return;
    activeRepositoryRef.current = repository.id;
    setProfileError(null);

    const fallback =
      profileDraft?.githubRepositoryId === repository.id
        ? "Couldn’t analyze this repository. Try again or enter its setup commands."
        : "Couldn’t analyze this repository. Check access and try again.";
    try {
      const response = await fetch(
        `/api/workspaces/${data.workspace.id}/repositories/${repository.id}/inference`,
        { method: "POST" },
      );
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        profile?: RepositoryProfileState;
      } | null;
      if (!response.ok || body?.profile?.githubRepositoryId !== repository.id) {
        setProfileError(workspaceActionError(response.status, body) ?? fallback);
        return;
      }
      if (activeRepositoryRef.current !== repository.id) return;
      setProfileDraft(body.profile);
      setProfileDirty(false);
    } catch {
      if (activeRepositoryRef.current !== repository.id) return;
      setProfileError(fallback);
    } finally {
      if (activeRepositoryRef.current === repository.id) {
        finishProfileAction();
      }
    }
  }

  async function analyzeRepository(repository: SettingsPageData["github"]["repositories"][number]) {
    if (selectedRepositoryId !== repository.id) {
      const selected = await selectRepository(repository.id);
      if (!selected) return;
    }

    await inferRepositoryProfile(repository);
  }

  function requestRepository(
    repository: SettingsPageData["github"]["repositories"][number],
    trigger: HTMLElement,
  ) {
    if (profileBusy) return;
    const resumesDraft = hasUnsavedProfile && profileDraft?.githubRepositoryId === repository.id;
    const action = () =>
      repository.profile || resumesDraft
        ? void selectRepository(repository.id)
        : void analyzeRepository(repository);
    const previousId =
      data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
    const discardsDraft = hasUnsavedProfile && !resumesDraft;
    if (discardsDraft || (previousId && previousId !== repository.id)) {
      switchFocusRef.current = trigger;
      setSwitchRequest({ run: action, discardsDraft });
    } else {
      action();
    }
  }

  async function saveRepositoryProfile() {
    if (
      !profileDraft ||
      !selectedRepository ||
      profileDraft.githubRepositoryId !== selectedRepository.id ||
      !beginProfileAction("saving")
    )
      return;

    setProfileError(null);

    const fallback = "Couldn’t save the repository profile. Try again.";
    try {
      const response = await fetch(`/api/workspaces/${data.workspace.id}/repository-profile`, {
        body: JSON.stringify({
          buildCommand: profileDraft.buildCommand,
          envKeySuggestions: profileDraft.envKeySuggestions,
          frameworkHints: profileDraft.frameworkHints,
          githubRepositoryId: selectedRepository.id,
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
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        latestSandboxCapabilityCheck?: SandboxCapabilityCheckState | null;
        profile?: RepositoryProfileState;
      } | null;
      if (
        !response.ok ||
        body?.profile?.githubRepositoryId !== selectedRepository.id ||
        !("latestSandboxCapabilityCheck" in body)
      ) {
        setProfileError(workspaceActionError(response.status, body) ?? fallback);
        return;
      }

      setData((current) =>
        applySavedRepositoryProfile(
          current,
          body.profile!,
          body.latestSandboxCapabilityCheck ?? null,
        ),
      );
      notifySessionRepositoriesChanged(data.workspace.id);
      setProfileDraft(body.profile);
      setProfileDirty(false);
      setFlashMessage({ kind: "success", text: "Repository profile saved." });
    } catch {
      setProfileError(fallback);
    } finally {
      finishProfileAction();
    }
  }

  function updateRepositoryOnboarding(repositoryId: string, onboarding: RepositoryOnboardingState) {
    setData((current) => applyRepositoryOnboarding(current, repositoryId, onboarding));
  }

  return (
    <Section
      anchorId="repository"
      disclosure={{
        attention: hasUnsavedProfile ? "Unsaved changes" : undefined,
        open: hasUnsavedProfile || Boolean(profileError),
        summary: selectableRepositories.length
          ? `${selectableRepositories.length} ${selectableRepositories.length === 1 ? "repository" : "repositories"}`
          : "No repositories yet",
      }}
      title="Repositories"
    >
      <div className="space-y-5">
        {profileError ? (
          <p
            className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
            role="alert"
          >
            {profileError}
          </p>
        ) : null}
        {selectableRepositories.length === 0 ? (
          <EmptyState
            density="compact"
            {...(!data.github.installation
              ? data.github.missingAppKeys.length
                ? {
                    description:
                      "Repositories appear here after the GitHub App is configured and installed.",
                    title: "GitHub App not configured",
                  }
                : {
                    description: "Install the GitHub App to see repositories here.",
                    title: "GitHub App not installed",
                  }
              : data.github.installation.suspended
                ? {
                    description:
                      "The GitHub App installation is suspended. Use Manage on GitHub to check it.",
                    title: "GitHub App suspended",
                  }
                : {
                    description:
                      "Check the app’s repository access on GitHub, then refresh repositories here.",
                    title: "No repositories available",
                  })}
            illustration="blueprint"
          />
        ) : (
          <ul className="divide-y divide-border rounded-content border border-border bg-sheet">
            {selectableRepositories.map((repository) => {
              const selected = selectedRepositoryId === repository.id;
              const ownsDraft = profileDraft?.githubRepositoryId === repository.id;
              const detachedDraft = !selected && ownsDraft && hasUnsavedProfile;
              const showProfileEditor = ownsDraft && (selected || detachedDraft);
              const rowProfileAction = selected ? profileAction : null;
              const rowBusy = rowProfileAction !== null;
              const showSetupControls =
                Boolean(repository.onboarding.setupPrUrl) ||
                repository.onboarding.status !== "ready" ||
                !hasCurrentWallieSkills(repository.onboarding);
              const showProfileAction =
                repository.onboarding.status === "ready" &&
                !showProfileEditor &&
                rowProfileAction !== "analyzing";
              const showActionRow = showSetupControls || showProfileAction;

              return (
                <li className="flex flex-col gap-3 px-4 py-3 sm:px-5" key={repository.id}>
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        className="min-w-0 text-base font-semibold text-foreground [overflow-wrap:anywhere] hover:text-accent"
                        href={repository.htmlUrl}
                        rel="noreferrer"
                        target="_blank"
                      >
                        {repository.fullName}
                      </a>
                      {repository.onboarding.status === "ready" ? (
                        <ConnectionEvidence label="Skills ready" state="ready" />
                      ) : (
                        <RepositorySetupStatus status={repository.onboarding.status} />
                      )}
                    </div>
                  </div>

                  {showActionRow ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {showSetupControls ? (
                        <RepositorySetupControls
                          canManage={data.canManage && !profileBusy}
                          onChange={updateRepositoryOnboarding}
                          repository={repository}
                          setMessage={setFlashMessage}
                          workspaceId={data.workspace.id}
                        />
                      ) : null}
                      {showProfileAction ? (
                        <Button
                          className={repository.profile ? "ui-button" : "ui-button-primary"}
                          disabled={!data.canManage || rowBusy || profileBusy}
                          onClick={(event) => requestRepository(repository, event.currentTarget)}
                          type="button"
                        >
                          {repository.profile ? "Edit repository profile" : "Analyze repository"}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}

                  <RepositorySetupMessages repository={repository} />
                  <details className="type-secondary border-t border-border pt-2 text-muted">
                    <summary className="w-fit cursor-pointer rounded-content hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                      Repository details
                    </summary>
                    <div className="mt-2 space-y-1">
                      <RepositoryMetadata repository={repository} />
                      {repository.description ? (
                        <p className="break-words">{repository.description}</p>
                      ) : null}
                    </div>
                  </details>
                  {detachedDraft ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
                      <p>Your unsaved edits are still here. Select this repository to resume.</p>
                      <Button
                        className="ui-button"
                        disabled={!data.canManage || profileBusy}
                        onClick={(event) => requestRepository(repository, event.currentTarget)}
                        type="button"
                      >
                        Resume profile editing
                      </Button>
                    </div>
                  ) : null}
                  {showProfileEditor && profileDraft ? (
                    <RepositoryProfileEditor
                      canManage={data.canManage && selected && !profileBusy}
                      dirty={hasUnsavedProfile}
                      isAnalyzing={profileAction === "analyzing"}
                      isSaving={profileAction === "saving"}
                      onChange={updateProfileDraft}
                      onInfer={() => void inferRepositoryProfile(repository)}
                      onSave={() => void saveRepositoryProfile()}
                      profile={profileDraft}
                    />
                  ) : selected && profileAction === "analyzing" ? (
                    <div className="py-2 text-[13px] text-muted">Analyzing repository…</div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <RepositorySwitchDialog
        dirty={switchRequest?.discardsDraft ?? false}
        onConfirm={() => {
          setSwitchRequest(null);
          switchRequest?.run();
        }}
        onOpenChange={(open) => {
          if (!open) setSwitchRequest(null);
        }}
        open={switchRequest !== null}
        restoreFocusRef={switchFocusRef}
      />
    </Section>
  );
}
