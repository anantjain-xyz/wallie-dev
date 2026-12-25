"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { WorkspaceGitHubData, WorkspaceGitHubRepository } from "@/features/github/data";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { repositoryZeroState } from "@/features/onboarding/github-setup-health";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { useReportStepDraft } from "@/features/onboarding/use-report-step-draft";
import { onboardingWorkspaceActionError } from "@/features/onboarding/verification-presentation";
import {
  RepositoryProfileEditor,
  RepositorySwitchDialog,
} from "@/features/repository-profile/repository-profile-editor";
import { useRepositorySetupActions } from "@/features/repositories/repository-setup-controls";
import type { FlashMessage } from "@/features/settings/settings-types";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";

import { repositoryStepActionState } from "./action-states";
import {
  RepositoryChecklistItem,
  RepositoryChecklistMessage,
  RepositoryChoiceList,
  SelectedRepositorySummary,
  SetupCommandsSummary,
  WallieSkillsActions,
  wallieSkillsSummary,
} from "./repository-checklist";
import { repositoryChecklistModel } from "./repository-checklist-model";
import { RepositoryZeroStatePanel } from "./repository-zero-state";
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
  const [profileError, setProfileError] = useState<{
    message: string;
    repositoryId: string;
  } | null>(null);
  const [choosingRepository, setChoosingRepository] = useState(false);
  const [editingCommands, setEditingCommands] = useState(false);
  const [skillsMessage, setSkillsMessage] = useState<FlashMessage | null>(null);
  const [commandsMessage, setCommandsMessage] = useState<FlashMessage | null>(null);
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
    setEditingCommands(false);
    setSkillsMessage(null);
    setCommandsMessage(null);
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
        setProfileError({
          message: onboardingWorkspaceActionError(response.status, body) ?? fallback,
          repositoryId: repository.id,
        });
        return;
      }
      const body = (await response.json()) as { profile: RepositoryProfileState };
      if (body.profile?.githubRepositoryId !== repository.id) throw new Error("Missing analysis");
      if (selectedRepositoryIdRef.current === repository.id) {
        setProfileDraft(body.profile);
        setProfileDirty(false);
      }
    } catch {
      setProfileError({ message: fallback, repositoryId: repository.id });
    } finally {
      setProfileAction(null);
    }
  }

  function requestRepository(repository: WorkspaceGitHubRepository, trigger: HTMLElement) {
    if (profileBusy || setupPendingId || isSaving) return;
    const previousId =
      data.onboarding.selectedGithubRepositoryId ?? data.github.primaryProfile?.githubRepositoryId;
    const action = async () => {
      setChoosingRepository(false);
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
    setCommandsMessage(null);

    const fallback = "Couldn’t save the setup commands. Try again.";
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
        setProfileError({
          message: onboardingWorkspaceActionError(response.status, body) ?? fallback,
          repositoryId,
        });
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
        setEditingCommands(false);
      }
      const skillsStatus = selectedRepository?.onboarding.status;
      if (
        selectedRepository?.id === repositoryId &&
        (skillsStatus === "pr_open" || skillsStatus === "ready")
      ) {
        await onCompleteStep("repository-profile", "Setup commands saved.");
      } else {
        setCommandsMessage({ kind: "success", text: "Setup commands saved." });
      }
    } catch {
      setProfileError({ message: fallback, repositoryId });
    } finally {
      setProfileAction(null);
    }
  }

  const zeroState = repositoryZeroState(data.github);
  if (zeroState) {
    return (
      <RepositoryZeroStatePanel
        data={data}
        isSaving={isSaving}
        onDataChange={onDataChange}
        onRepositorySetupMessage={onRepositorySetupMessage}
        onSelectStep={onSelectStep}
        state={zeroState}
      />
    );
  }

  const commandsSaved =
    Boolean(selectedRepository) &&
    data.setupHealth.primaryRepositoryProfile.configured &&
    data.setupHealth.primaryRepositoryProfile.repositoryId === selectedRepository?.id &&
    !hasUnsavedProfile;
  const checklist = repositoryChecklistModel({
    commandsSaved,
    skillsStatus: selectedRepository?.onboarding.status ?? null,
  });
  const showRepositoryChoices = !selectedRepository || choosingRepository;
  const showCommandsEditor =
    Boolean(selectedRepository) &&
    profileDraft?.githubRepositoryId === selectedRepository?.id &&
    (!commandsSaved || editingCommands);
  const actionsDisabled = !data.canManage || isSaving || profileBusy || Boolean(setupPendingId);

  return (
    <>
      <ol aria-label="Repository setup" className="divide-y divide-border border-y border-border">
        <RepositoryChecklistItem
          current={checklist.primary === "repository"}
          position={1}
          state={checklist.repository}
          summary={
            showRepositoryChoices
              ? "Choose the repository Wallie’s agent works in. You can change it later."
              : null
          }
          title="Repository"
        >
          {showRepositoryChoices ? (
            <RepositoryChoiceList
              disabled={actionsDisabled}
              emphasizeChoice={checklist.primary === "repository" && repositories.length === 1}
              onCancel={selectedRepository ? () => setChoosingRepository(false) : undefined}
              onChoose={requestRepository}
              repositories={repositories}
              selectedId={selectedRepository?.id ?? null}
            />
          ) : selectedRepository ? (
            <SelectedRepositorySummary
              canChange={repositories.length > 1}
              disabled={actionsDisabled}
              onChange={() => setChoosingRepository(true)}
              repository={selectedRepository}
            />
          ) : null}
        </RepositoryChecklistItem>

        <RepositoryChecklistItem
          current={checklist.primary === "skills"}
          position={2}
          state={checklist.skills}
          summary={
            selectedRepository
              ? wallieSkillsSummary(selectedRepository)
              : "Choose a repository first."
          }
          title="Wallie skills"
        >
          {selectedRepository ? (
            <RepositorySkillsActions
              // A new repository starts with closed dialogs and no pending result.
              key={selectedRepository.id}
              canManage={
                data.canManage &&
                !isSaving &&
                !profileBusy &&
                (!setupPendingId || setupPendingId === selectedRepository.id)
              }
              emphasis={checklist.primary === "skills" ? "prepare" : null}
              message={skillsMessage}
              onChange={onRepositoryOnboardingChange}
              onMessage={(message) => {
                if (!message) onRepositorySetupMessage(null);
                setSkillsMessage(message);
              }}
              onPendingChange={(pending) =>
                setSetupPendingId(pending ? selectedRepository.id : null)
              }
              repository={selectedRepository}
              workspaceId={data.workspace.id}
            />
          ) : null}
        </RepositoryChecklistItem>

        <RepositoryChecklistItem
          current={checklist.primary === "commands"}
          position={3}
          state={checklist.commands}
          summary={
            !selectedRepository
              ? "Choose a repository first."
              : commandsSaved && !editingCommands
                ? null
                : profileDraft?.githubRepositoryId === selectedRepository.id
                  ? "Check the commands Wallie found. Runs use them to install, build, and test changes."
                  : "Wallie reads the repository to suggest how to install, build, and test it."
          }
          title="Setup commands"
        >
          {profileError && profileError.repositoryId === selectedRepository?.id ? (
            <div
              className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
              role="alert"
            >
              {profileError.message}
            </div>
          ) : null}
          {!selectedRepository ? null : showCommandsEditor && profileDraft ? (
            <>
              <RepositoryProfileEditor
                canManage={data.canManage && !isSaving && !setupPendingId}
                dirty={hasUnsavedProfile}
                heading={null}
                isAnalyzing={profileAnalyzing}
                isSaving={profileSaving}
                onCancel={
                  commandsSaved || selectedRepository.profile?.id
                    ? () => {
                        setProfileDraft(selectedRepository.profile ?? profileDraft);
                        setProfileDirty(false);
                        setEditingCommands(false);
                      }
                    : undefined
                }
                onChange={(profile, dirty = false) => {
                  setProfileDraft(profile);
                  setProfileDirty(dirty);
                }}
                onInfer={() => void inferRepositoryProfile(selectedRepository)}
                onSave={() => void saveRepositoryProfile()}
                profile={profileDraft}
                saveEmphasis={checklist.primary === "commands" ? "primary" : "secondary"}
                saveLabel="Save commands"
              />
              <RepositoryChecklistMessage message={commandsMessage} />
            </>
          ) : profileDraft?.githubRepositoryId === selectedRepository.id ? (
            <SetupCommandsSummary
              disabled={actionsDisabled}
              message={commandsMessage}
              onEdit={() => {
                setCommandsMessage(null);
                setEditingCommands(true);
              }}
              profile={profileDraft}
            />
          ) : profileAnalyzing ? (
            <p className="text-[13px] text-muted" role="status">
              Analyzing repository…
            </p>
          ) : (
            <Button
              className={
                checklist.primary === "commands"
                  ? "ui-button-primary min-h-11"
                  : "ui-button min-h-11"
              }
              disabled={actionsDisabled}
              onClick={(event) => requestRepository(selectedRepository, event.currentTarget)}
              type="button"
            >
              Analyze repository
            </Button>
          )}
        </RepositoryChecklistItem>
      </ol>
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

/** Wallie skills for the selected repository; owns the setup actions so they stay mounted. */
function RepositorySkillsActions({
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
  return (
    <WallieSkillsActions
      actions={actions}
      canManage={canManage}
      confirmManual={confirmManual}
      emphasis={emphasis}
      message={message}
      onConfirmManualChange={setConfirmManual}
      repository={repository}
    />
  );
}

export function applySavedRepositoryProfileToData(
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
  // An archived selection can't be set up, so the step asks for a repository again.
  return (
    data.github.repositories.find(
      (repository) => repository.id === selectedRepositoryId && !repository.isArchived,
    ) ?? null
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
