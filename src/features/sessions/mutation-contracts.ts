import type { SessionPhaseStatus } from "@/features/sessions/types";

export type SessionMutationErrorCode =
  | "archived"
  | "forbidden"
  | "invalid_input"
  | "invalid_state"
  | "mutation_conflict"
  | "mutation_failed"
  | "not_found"
  | "pr_readiness"
  | "rate_limited"
  | "blocking_review"
  | "reconciliation_required"
  | "stale_version"
  | "unauthorized";

export type SessionMutationErrorResponse = {
  code: SessionMutationErrorCode;
  error: string;
  reason?: "scope_revision" | "unanswered_clarification" | "workflow_starting" | "workflow_started";
};

export type SessionTitleMutationResult = {
  id: string;
  title: string;
  updatedAt: string;
};

export type SessionMutationStage = {
  description: string;
  id: string;
  name: string;
  position: number;
  slug: string;
};

export type SessionPhaseMutationResult = {
  feedbackBatchId?: string;
  revisionJobId?: string;
  revisionRunId?: string;
  revisionGeneration?: string;
  archivedAt: string | null;
  currentArtifactId?: string | null;
  artifactVersion: number;
  currentStageId: string;
  currentStage: SessionMutationStage;
  id: string;
  phaseStatus: SessionPhaseStatus;
  rejectionCount: number;
  updatedAt: string;
};
