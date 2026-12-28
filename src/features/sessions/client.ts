import type {
  ExhaustedFeedbackReceipt,
  FeedbackReceipt,
  SessionMutationStage,
  SessionPhaseMutationResult,
  SessionTitleMutationResult,
} from "@/features/sessions/mutation-contracts";
import { updateSessionTitleClientInputSchema } from "@/features/sessions/update-title";
import {
  SessionWriteResponseError,
  isUnconfirmedSessionWrite,
  sessionWriteRejection,
} from "@/features/sessions/write-outcome";
import type {
  SessionCreationStageOption,
  SessionRepositoryOption,
} from "@/features/sessions/types";
import type { WorkflowIntakeSelection } from "@/lib/factory-workflows/intake-selection";
import {
  routingOverrideOptionsSchema,
  type RoutingOverride,
  type RoutingOverrideOptions,
} from "@/lib/model-routing/operation-contracts";
import type { SessionArchiveState } from "@/lib/pipeline/archive";
import type { SessionAttachmentUploadResponse } from "@/lib/storage/contracts";

export type CreateSessionInput = {
  attachmentIds?: string[];
  autoApprovePlanStage?: boolean;
  draftSpecification?: boolean;
  factoryDefinitionDigest?: string;
  factoryId?: string;
  githubRepositoryId?: string | null;
  linearIssueUrl?: string | null;
  promptMd?: string | null;
  requestId?: string;
  routingOverride?: RoutingOverride;
  selectedStageIds?: string[];
  title?: string | null;
  workflowSelection?: WorkflowIntakeSelection;
  workspaceId: string;
};

export type CreateSessionResult = {
  canonicalUrl: string;
  number: number;
};

export class SessionOptionsChangedError extends Error {
  readonly code = "session_options_changed";

  constructor(message: string) {
    super(message);
    this.name = "SessionOptionsChangedError";
  }
}

export class SessionAttachmentsChangedError extends Error {
  readonly code = "session_attachments_changed";

  constructor(message: string) {
    super(message);
    this.name = "SessionAttachmentsChangedError";
  }
}

function sessionCreationErrorCopy(
  code: string | undefined,
  status: number,
  setupHref: string | undefined,
  fallback: string,
) {
  switch (code) {
    case "session_request_conflict":
      return "A session was already created for that request. Check Sessions before starting another.";
    case "factory_access_denied":
      return "You can’t start a session with these factory settings.";
    case "factory_archived":
      return "This factory is archived.";
    case "factory_definition_required":
      return (
        "This factory needs a release before it can start sessions." +
        (setupHref ? "" : " Ask a workspace admin to publish one.")
      );
    case "factory_repository_unavailable":
      return "This factory needs a writable repository to start a session.";
    case "factory_pipeline_unavailable":
      return "This pipeline has no stages. Ask a workspace admin to configure it.";
    case "workspace_setup_required":
      return "Set up this workspace before starting a session.";
    case "factory_execution_unready":
    case "factory_profile_unavailable":
      return "This factory isn’t ready to start sessions.";
    case "factory_credential_unavailable":
      return "This factory’s agent credential isn’t available.";
    case "sandbox_connection_missing":
    case "sandbox_connection_invalid":
      return "Connect a sandbox before starting this session.";
    case "sandbox_capability_check_stale":
      return "Verify the sandbox connection before starting this session.";
    case "repository_archived":
    case "repository_unavailable":
      return "Choose a repository that’s available to this factory.";
    case "execution_budget_exhausted":
      return "The execution budget is exhausted.";
    default:
      if (status === 404) return "This factory’s session options aren’t available.";
      return sessionWriteRejection(new SessionWriteResponseError(status)) ?? fallback;
  }
}

export type UpdateSessionTitleInput = {
  sessionId: string;
  title: string;
};

export type SessionRepositoryOptionsResult = {
  canAutoApprovePlanStage?: boolean;
  canDraftSpecification?: boolean;
  defaultGithubRepositoryId: string | null;
  factoryDefinitionDigest?: string;
  factoryId?: string;
  linearIssueLinking?: boolean;
  pipelineId: string | null;
  /** The plan stage, once its slug is no longer "plan". */
  renamedPlanStageId?: string;
  repositoryOptions: SessionRepositoryOption[];
  routingOverrideOptions?: RoutingOverrideOptions;
  stageOptions: SessionCreationStageOption[];
};

export type ScopedSessionRepositoryOptionsResult = SessionRepositoryOptionsResult & {
  factoryId: string;
  linearIssueLinking: boolean;
};

export type SessionCreationFactory = { id: string; name: string };

export async function loadSessionCreationFactoriesFromClient(input: {
  signal: AbortSignal;
  workspaceId: string;
}): Promise<SessionCreationFactory[]> {
  const response = await fetch(
    `/api/workspaces/${encodeURIComponent(input.workspaceId)}/session-factories`,
    { cache: "no-store", signal: input.signal },
  );
  const payload = (await response.json().catch(() => null)) as {
    factories?: SessionCreationFactory[];
    error?: string;
  } | null;
  if (!response.ok) throw new Error(payload?.error ?? "Couldn’t load factories.");
  if (
    !Array.isArray(payload?.factories) ||
    payload.factories.some(
      (factory) => typeof factory?.id !== "string" || typeof factory.name !== "string",
    )
  ) {
    throw new Error("The factory list response was invalid.");
  }
  return payload.factories;
}

export async function uploadSessionAttachmentFromClient(input: {
  file: File;
  workspaceId: string;
}): Promise<SessionAttachmentUploadResponse> {
  const formData = new FormData();
  formData.append("file", input.file);

  const response = await fetch(
    `/api/workspaces/${encodeURIComponent(input.workspaceId)}/session-attachments`,
    { body: formData, method: "POST" },
  );
  const payload = (await response.json().catch(() => null)) as
    | (Partial<SessionAttachmentUploadResponse> & { error?: string })
    | null;

  if (!response.ok) {
    throw new Error(payload?.error ?? "Failed to upload session image.");
  }

  if (
    typeof payload?.id !== "string" ||
    typeof payload.fileName !== "string" ||
    typeof payload.contentType !== "string" ||
    typeof payload.sizeBytes !== "number"
  ) {
    throw new Error("Session image response was invalid.");
  }

  return payload as SessionAttachmentUploadResponse;
}

export async function deletePendingSessionAttachmentFromClient(input: {
  attachmentId: string;
  workspaceId: string;
}) {
  const response = await fetch(
    `/api/workspaces/${encodeURIComponent(input.workspaceId)}/session-attachments/${encodeURIComponent(input.attachmentId)}`,
    { method: "DELETE" },
  );

  if (response.ok || response.status === 404) return;

  const payload = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(payload?.error ?? "Failed to remove session image.");
}

export async function loadSessionStateFromClient(input: {
  sessionId: string;
}): Promise<SessionPhaseMutationResult> {
  const response = await fetch(`/api/sessions/${input.sessionId}/state`, { method: "GET" });
  const payload = (await response.json().catch(() => null)) as
    | (Partial<SessionPhaseMutationResult> & { error?: string })
    | null;

  if (!response.ok) {
    throw new Error(payload?.error ?? "Failed to reconcile the session stage.");
  }

  if (!isSessionPhaseMutationResult(payload)) {
    throw new Error("Session state response was invalid.");
  }

  return payload;
}

/** The receipt that confirms feedback queued a rerun. */
export function isFeedbackReceipt(
  receipt: { [Key in keyof FeedbackReceipt]?: unknown } | null,
): receipt is FeedbackReceipt {
  return (
    receipt !== null &&
    [receipt.feedbackBatchId, receipt.revisionJobId, receipt.revisionRunId].every(
      (id) => typeof id === "string" && id.length > 0,
    ) &&
    receipt.revisionGeneration === receipt.revisionJobId
  );
}

export function isExhaustedFeedbackReceipt(
  receipt: { feedbackBatchId?: unknown; executionExhausted?: unknown } | null,
): receipt is ExhaustedFeedbackReceipt {
  return (
    receipt?.executionExhausted === true &&
    typeof receipt.feedbackBatchId === "string" &&
    receipt.feedbackBatchId.length > 0
  );
}

export function isSessionPhaseMutationResult(
  payload: Partial<SessionPhaseMutationResult> | null,
): payload is SessionPhaseMutationResult {
  const stage = payload?.currentStage as Partial<SessionMutationStage> | undefined;

  return Boolean(
    payload &&
    (payload.archivedAt === null || typeof payload.archivedAt === "string") &&
    typeof payload.artifactVersion === "number" &&
    typeof payload.currentStageId === "string" &&
    stage &&
    typeof stage.description === "string" &&
    typeof stage.id === "string" &&
    typeof stage.name === "string" &&
    typeof stage.position === "number" &&
    typeof stage.slug === "string" &&
    stage.id === payload.currentStageId &&
    typeof payload.id === "string" &&
    ["in_progress", "approved", "awaiting_review", "rejected"].includes(
      payload.phaseStatus ?? "",
    ) &&
    typeof payload.rejectionCount === "number" &&
    typeof payload.updatedAt === "string",
  );
}

export async function loadSessionRepositoryOptionsFromClient(input: {
  factoryId: string;
  workspaceId: string;
}): Promise<ScopedSessionRepositoryOptionsResult> {
  const query = new URLSearchParams({ factoryId: input.factoryId });
  const response = await fetch(
    `/api/workspaces/${input.workspaceId}/session-repositories?${query}`,
    {
      cache: "no-store",
      method: "GET",
    },
  );
  const responsePayload = (await response.json().catch(() => null)) as
    | (Partial<Omit<ScopedSessionRepositoryOptionsResult, "routingOverrideOptions">> & {
        code?: string;
        routingOverrideOptions?: unknown;
        setupHref?: string;
      })
    | null;

  if (!response.ok) {
    const setupHref = readSessionSetupHref(responsePayload?.setupHref);
    throw new SessionCreationRejectedError(
      sessionCreationErrorCopy(
        responsePayload?.code,
        response.status,
        setupHref,
        "Couldn’t load session options.",
      ),
      response.status,
      setupHref,
      responsePayload?.code,
    );
  }

  if (
    !Array.isArray(responsePayload?.repositoryOptions) ||
    !Array.isArray(responsePayload?.stageOptions) ||
    responsePayload.factoryId !== input.factoryId ||
    typeof responsePayload.linearIssueLinking !== "boolean" ||
    (responsePayload.factoryDefinitionDigest !== undefined &&
      (typeof responsePayload.factoryDefinitionDigest !== "string" ||
        !/^[0-9a-f]{64}$/.test(responsePayload.factoryDefinitionDigest)))
  ) {
    throw new Error("Session options response was invalid.");
  }

  const { factoryDefinitionDigest } = responsePayload;
  const overrideOptions = routingOverrideOptionsSchema
    .optional()
    .safeParse(responsePayload.routingOverrideOptions);
  if (!overrideOptions.success) throw new Error("Session routing options response was invalid.");
  return {
    ...(responsePayload.canAutoApprovePlanStage === true ? { canAutoApprovePlanStage: true } : {}),
    ...(responsePayload.canDraftSpecification === true ? { canDraftSpecification: true } : {}),
    defaultGithubRepositoryId: responsePayload.defaultGithubRepositoryId ?? null,
    ...(factoryDefinitionDigest ? { factoryDefinitionDigest } : {}),
    factoryId: responsePayload.factoryId,
    linearIssueLinking: responsePayload.linearIssueLinking,
    pipelineId: responsePayload.pipelineId ?? null,
    ...(typeof responsePayload.renamedPlanStageId === "string"
      ? { renamedPlanStageId: responsePayload.renamedPlanStageId }
      : {}),
    repositoryOptions: responsePayload.repositoryOptions,
    ...(factoryDefinitionDigest && overrideOptions.data
      ? { routingOverrideOptions: overrideOptions.data }
      : {}),
    stageOptions: responsePayload.stageOptions,
  };
}

export class SessionCreationRejectedError extends Error {
  readonly creationRejected = true;

  constructor(
    message: string,
    readonly status?: number,
    readonly setupHref?: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

function readSessionSetupHref(value: unknown) {
  return typeof value === "string" && /^\/w\/[a-z0-9][a-z0-9-]*\//.test(value) ? value : undefined;
}

export async function createSessionFromClient(
  input: CreateSessionInput,
): Promise<CreateSessionResult> {
  const linearIssueUrl = input.linearIssueUrl?.trim() || null;
  const trimmedPrompt = input.promptMd?.trim() ?? "";
  if (!linearIssueUrl && trimmedPrompt.length === 0) {
    throw new Error("Enter a Linear issue URL or a prompt.");
  }

  const payload = {
    ...(input.attachmentIds ? { attachmentIds: input.attachmentIds } : {}),
    ...(input.autoApprovePlanStage ? { autoApprovePlanStage: true } : {}),
    ...(input.draftSpecification ? { draftSpecification: true } : {}),
    ...(input.factoryDefinitionDigest
      ? { factoryDefinitionDigest: input.factoryDefinitionDigest }
      : {}),
    ...(input.factoryId ? { factoryId: input.factoryId } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}),
    githubRepositoryId: input.githubRepositoryId?.trim() || null,
    linearIssueUrl,
    promptMd: trimmedPrompt,
    ...(input.routingOverride ? { routingOverride: input.routingOverride } : {}),
    ...(input.selectedStageIds ? { selectedStageIds: input.selectedStageIds } : {}),
    title: input.title?.trim() || null,
    ...(input.workflowSelection ? { workflowSelection: input.workflowSelection } : {}),
    workspaceId: input.workspaceId,
  };

  const response = await fetch("/api/sessions", {
    body: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const responsePayload = (await response.json().catch(() => null)) as {
    code?: string;
    error?: string;
    setupHref?: string;
    canonicalUrl?: string;
    number?: number;
  } | null;

  if (!response.ok) {
    if (response.status === 409 && responsePayload?.code === "session_attachments_changed") {
      throw new SessionAttachmentsChangedError(
        "Some images changed or expired. Remove them and upload them again.",
      );
    }
    if (response.status === 409 && responsePayload?.code === "session_options_changed") {
      throw new SessionOptionsChangedError(
        "Session options changed. Review the refreshed options, then start again.",
      );
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      const setupHref = readSessionSetupHref(responsePayload?.setupHref);
      const code =
        responsePayload?.code === "session_request_conflict" && response.status !== 409
          ? undefined
          : responsePayload?.code;
      throw new SessionCreationRejectedError(
        sessionCreationErrorCopy(
          code,
          response.status,
          setupHref,
          linearIssueUrl
            ? "Check the Linear issue link or start from a prompt."
            : "Check your session options before starting again.",
        ),
        response.status,
        setupHref,
        code,
      );
    }
    throw new Error("No session creation receipt.");
  }

  if (
    typeof responsePayload?.number !== "number" ||
    typeof responsePayload.canonicalUrl !== "string"
  ) {
    throw new Error("Session response did not include a session number.");
  }

  return { canonicalUrl: responsePayload.canonicalUrl, number: responsePayload.number };
}

export async function updateSessionTitleFromClient(
  input: UpdateSessionTitleInput,
): Promise<SessionTitleMutationResult> {
  const parsed = updateSessionTitleClientInputSchema.parse(input);

  const response = await fetch(`/api/sessions/${parsed.sessionId}`, {
    body: JSON.stringify({ title: parsed.title }),
    headers: { "content-type": "application/json" },
    method: "PATCH",
  });
  const responsePayload = (await response.json().catch(() => null)) as
    | (Partial<SessionTitleMutationResult> & { error?: string })
    | null;

  if (!response.ok) {
    throw new Error(responsePayload?.error ?? "Failed to update session title.");
  }

  if (
    typeof responsePayload?.id !== "string" ||
    typeof responsePayload.title !== "string" ||
    typeof responsePayload.updatedAt !== "string"
  ) {
    throw new Error("Session title response was invalid.");
  }

  return {
    id: responsePayload.id,
    title: responsePayload.title,
    updatedAt: responsePayload.updatedAt,
  };
}

async function mutateSessionArchive(
  sessionId: string,
  method: "DELETE" | "POST",
  expectedArchivedAt?: string,
): Promise<SessionArchiveState> {
  const response = await fetch(`/api/sessions/${sessionId}/archive`, {
    ...(expectedArchivedAt
      ? {
          body: JSON.stringify({ expectedArchivedAt }),
          headers: { "content-type": "application/json" },
        }
      : {}),
    method,
  });
  const responsePayload = (await response.json().catch(() => null)) as
    | (Partial<SessionArchiveState> & { code?: string })
    | null;

  if (!response.ok) {
    throw new SessionWriteResponseError(response.status, responsePayload?.code);
  }

  if (
    responsePayload?.id !== sessionId ||
    (responsePayload.archivedAt !== null && typeof responsePayload.archivedAt !== "string") ||
    typeof responsePayload.phaseStatus !== "string" ||
    typeof responsePayload.updatedAt !== "string"
  ) {
    throw new Error("Session archive response was invalid.");
  }

  return {
    archivedAt: responsePayload.archivedAt,
    id: responsePayload.id,
    phaseStatus: responsePayload.phaseStatus,
    updatedAt: responsePayload.updatedAt,
  };
}

export function describeArchiveError(error: unknown, action: "archive" | "unarchive") {
  if (isUnconfirmedSessionWrite(error)) {
    return action === "archive"
      ? "Archive not confirmed. Refresh the list or session to check."
      : "Unarchive not confirmed. Refresh the list or session to check.";
  }
  if (error instanceof SessionWriteResponseError && error.code === "retained_content_erased") {
    return "This session can’t be unarchived because its retained content was erased.";
  }
  return sessionWriteRejection(error) ?? "Refresh the session before trying again.";
}

export async function archiveSessionFromClient(input: {
  sessionId: string;
}): Promise<SessionArchiveState> {
  return mutateSessionArchive(input.sessionId, "POST");
}

export async function unarchiveSessionFromClient(input: {
  expectedArchivedAt?: string;
  sessionId: string;
}): Promise<SessionArchiveState> {
  return mutateSessionArchive(input.sessionId, "DELETE", input.expectedArchivedAt);
}

export type SessionPinResult = { pinnedAt: string | null; sessionId: string };

async function mutateSessionPin(
  sessionId: string,
  method: "DELETE" | "PUT",
): Promise<SessionPinResult> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/pin`, {
    cache: "no-store",
    method,
  });
  const payload = (await response.json().catch(() => null)) as {
    code?: string;
    pinnedAt?: unknown;
    sessionId?: unknown;
  } | null;
  if (!response.ok) throw new SessionWriteResponseError(response.status, payload?.code);
  if (
    payload?.sessionId !== sessionId ||
    (payload.pinnedAt !== null && typeof payload.pinnedAt !== "string") ||
    (method === "PUT") !== (typeof payload.pinnedAt === "string")
  ) {
    throw new Error("Session pin response was invalid.");
  }
  return { pinnedAt: payload.pinnedAt, sessionId };
}

/** Pins the session to the top of the caller's sidebar (their own pin only). */
export function pinSessionFromClient(input: { sessionId: string }): Promise<SessionPinResult> {
  return mutateSessionPin(input.sessionId, "PUT");
}

export function unpinSessionFromClient(input: { sessionId: string }): Promise<SessionPinResult> {
  return mutateSessionPin(input.sessionId, "DELETE");
}
