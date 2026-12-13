import type { ReactNode } from "react";

import type { WorkspaceGitHubRepository } from "@/features/github/data";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import type {
  RuntimeReadiness,
  VerifyChecklistItem,
} from "@/features/onboarding/runtime-readiness";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import type { RepositoryOnboardingState } from "@/lib/repo-onboarding/contracts";
import type { FlashMessage } from "@/features/settings/settings-types";

export type OnboardingDataUpdate =
  | WorkspaceOnboardingData
  | ((currentData: WorkspaceOnboardingData) => WorkspaceOnboardingData);

export type OnboardingDataChange = (update: OnboardingDataUpdate) => void;

export type RuntimeCompletionState = {
  hasInvalidDrafts: boolean;
  hasUnsavedDrafts: boolean;
  readiness: RuntimeReadiness;
};

export type OnboardingStepDraftState = { dirty: boolean; pending: boolean };

export type OnboardingStepProps = {
  data: WorkspaceOnboardingData;
  defaultPipelineHref?: string;
  githubLinkExisting?: ReactNode;
  initialNow?: string;
  isSaving: boolean;
  onCompleteStep: (action: string, savedMessage?: string) => Promise<boolean>;
  /** Finishes setup from the Verify step once every check passes. */
  onFinishSetup?: () => Promise<void>;
  /** Puts a pipeline the Pipeline step just saved into the setup data; saving doesn't advance. */
  onPipelineSaved?: (pipeline: NonNullable<WorkspaceOnboardingData["pipeline"]>) => void;
  onDataChange: OnboardingDataChange;
  onRefresh: (action: string) => Promise<boolean | void>;
  onRepositoryOnboardingChange: (
    repositoryId: string,
    onboarding: RepositoryOnboardingState,
  ) => void;
  onRepositorySetupMessage: (message: FlashMessage | null) => void;
  onRuntimeStateChange: (state: RuntimeCompletionState) => void;
  onDraftStateChange?: (state: OnboardingStepDraftState) => void;
  /** Tells the shared footer what Continue and Skip do on this step; null clears it. */
  onStepActionStateChange?: (state: OnboardingStepActionState | null) => void;
  onVerificationPendingChange?: (pending: boolean) => void;
  onSelectStep: (step: WorkspaceOnboardingStep) => void;
  onSelectGithubRepository: (repository: WorkspaceGitHubRepository) => Promise<boolean>;
  verificationChecklist?: VerifyChecklistItem[];
  verificationNeedsRefresh?: boolean;
};
