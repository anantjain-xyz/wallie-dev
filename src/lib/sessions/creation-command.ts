import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  type CreateSessionPayload,
  normalizeCreateSessionPayload,
} from "@/features/sessions/create";
import type { WallieSessionRepository } from "@/features/wallie/types";
import { errorCode } from "@/lib/error-code";
import { getErrorMessage } from "@/lib/error-message";
import { factoryWritableRepositoryIds } from "@/lib/factory-definitions/repository-bindings";
import { loadActiveFactoryExecution } from "@/lib/factory-definitions/runtime-definition";
import {
  factoryDefinitionRuntimes,
  hasStageAgentOverrides,
} from "@/lib/factory-definitions/stage-agent";
import { fetchLinearIssue, type LinearIssue } from "@/lib/linear/client";
import { isStageScopedRouting } from "@/lib/model-routing/contracts";
import { selectReviewedFactoryRoutingActivation } from "@/lib/model-routing/reviewed-activation";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import { loadBrowserSessionFactories } from "@/lib/sessions/browser-factory";
import { generateSessionTitle } from "@/lib/sessions/generate-title";
import { fingerprintSessionCreation } from "@/lib/sessions/creation-request";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import {
  assertSessionFactoryCredentialReady,
  assertSessionFirstRunReady,
  assertSessionSandboxCapabilityReady,
  createSessionWithFirstJob,
  type CreateSessionWithFirstJobResult,
  findSessionCreationRequest,
  loadSessionFirstRunPrerequisites,
  WallieActionError,
} from "@/lib/wallie/service";
import type { WorkspaceAccessContext } from "@/lib/workspaces/access";

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;

type SessionCreationFailureKind =
  | "conflict"
  | "failed"
  | "forbidden"
  | "invalid_input"
  | "not_found"
  | "unready";

type SessionCreationErrorCode =
  | "factory_access_denied"
  | "factory_archived"
  | "factory_definition_required"
  | "factory_execution_unready"
  | "factory_pipeline_unavailable"
  | "factory_repository_unavailable"
  | "linear_issue_already_linked"
  | "session_attachments_changed"
  | "session_options_changed"
  | "session_request_conflict"
  | "workspace_setup_required";

type SessionCreationFailure =
  | { kind: SessionCreationFailureKind; message: string; code?: SessionCreationErrorCode }
  | { kind: "wallie_action"; cause: WallieActionError };

type SessionCreationCommandResult =
  | { ok: true; session: CreateSessionWithFirstJobResult }
  | { ok: false; failure: SessionCreationFailure };

const repositoryPreflightSelect = "id, full_name, html_url, default_branch, is_archived";

function creationFailure(
  kind: SessionCreationFailureKind,
  message: string,
  code?: SessionCreationErrorCode,
): SessionCreationCommandResult {
  return { ok: false, failure: { kind, message, code } };
}

function sessionOptionsChanged() {
  return creationFailure(
    "conflict",
    "Session options changed. Refresh the repository and stages, then try again.",
    "session_options_changed",
  );
}

function factoryAccessDenied() {
  return creationFailure(
    "forbidden",
    "You cannot start a session with the selected factory resources.",
    "factory_access_denied",
  );
}

function mapWallieSessionRepository(row: {
  default_branch: string | null;
  full_name: string;
  html_url: string;
  id: string;
  is_archived: boolean;
}): WallieSessionRepository {
  return {
    defaultBranch: row.default_branch,
    fullName: row.full_name,
    htmlUrl: row.html_url,
    id: row.id,
    isArchived: row.is_archived,
  };
}

async function loadSessionRepositoryById(input: {
  admin: AdminClient;
  factoryId: string;
  repositoryId: string;
  requireActive?: boolean;
  workspaceId: string;
}): Promise<WallieSessionRepository | null> {
  let query = input.admin
    .from("github_repositories")
    .select(`${repositoryPreflightSelect}, github_installations!inner(id)`)
    .eq("id", input.repositoryId)
    .eq("workspace_id", input.workspaceId)
    .eq("factory_id", input.factoryId)
    .eq("github_installations.workspace_id", input.workspaceId)
    .eq("github_installations.suspended", false);

  if (input.requireActive) {
    query = query.eq("is_archived", false);
  }
  const { data, error } = await query.maybeSingle();

  if (error) {
    throw error;
  }

  return data ? mapWallieSessionRepository(data) : null;
}

async function loadFirstAvailableSessionRepository(input: {
  admin: AdminClient;
  factoryId: string;
  workspaceId: string;
}): Promise<WallieSessionRepository | null> {
  const { data, error } = await input.admin
    .from("github_repositories")
    .select(`${repositoryPreflightSelect}, github_installations!inner(id)`)
    .eq("workspace_id", input.workspaceId)
    .eq("factory_id", input.factoryId)
    .eq("is_archived", false)
    .eq("github_installations.workspace_id", input.workspaceId)
    .eq("github_installations.suspended", false)
    .order("full_name", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data ? mapWallieSessionRepository(data) : null;
}

async function loadDefaultSessionRepository(input: {
  admin: AdminClient;
  factoryId: string;
  onboardingRepositoryId: string | null;
  workspaceId: string;
}): Promise<{
  configuredRepository: WallieSessionRepository | null;
  sessionRepository: WallieSessionRepository | null;
}> {
  const { data: primaryProfileRow, error: primaryProfileError } = await input.admin
    .from("workspace_repository_profiles")
    .select("github_repository_id")
    .eq("workspace_id", input.workspaceId)
    .eq("is_primary", true)
    .maybeSingle();

  if (primaryProfileError) {
    throw primaryProfileError;
  }

  const candidateIds = [
    primaryProfileRow?.github_repository_id ?? null,
    input.onboardingRepositoryId,
  ].filter((repositoryId): repositoryId is string => Boolean(repositoryId));

  let configuredRepository: WallieSessionRepository | null = null;

  for (const repositoryId of candidateIds) {
    const repository = await loadSessionRepositoryById({
      admin: input.admin,
      factoryId: input.factoryId,
      repositoryId,
      workspaceId: input.workspaceId,
    });

    if (!repository) {
      continue;
    }

    configuredRepository ??= repository;

    if (!repository.isArchived) {
      return {
        configuredRepository,
        sessionRepository: repository,
      };
    }
  }

  const fallbackRepository = await loadFirstAvailableSessionRepository(input);

  return {
    configuredRepository: configuredRepository ?? fallbackRepository,
    sessionRepository: fallbackRepository,
  };
}

async function loadWorkspaceLinearIssue(input: {
  admin: AdminClient;
  issueIdentifier: string;
  workspaceId: string;
}): Promise<LinearIssue> {
  const { data, error } = await input.admin
    .from("workspace_secrets")
    .select("encrypted_value")
    .eq("workspace_id", input.workspaceId)
    .eq("key", "LINEAR_API_KEY")
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!data) {
    throw new Error("Connect Linear before linking an issue to a session.");
  }

  return fetchLinearIssue(decryptSecretValue(data.encrypted_value), input.issueIdentifier);
}

/**
 * The value that the database compares to allow one session per Linear issue. An issue that moves
 * to another team gets a new key, and older sessions store its id, so when a session in the
 * workspace holds the issue already, use the value that session stores. The search needs the admin
 * client: like the unique index, it covers factories that the member cannot read.
 */
async function resolveLinkedIssueId(input: {
  admin: AdminClient;
  issue: LinearIssue;
  restartOfSessionId?: string;
  workspaceId: string;
}): Promise<string> {
  const { id, identifier, previousIdentifiers } = input.issue;
  const { data, error } = await input.admin
    .from("sessions")
    .select("id, linear_issue_id")
    .eq("workspace_id", input.workspaceId)
    .in("linear_issue_id", [identifier, ...previousIdentifiers, id]);
  if (error) throw error;

  const held =
    data.find((session) => session.linear_issue_id === identifier) ??
    data.find((session) => session.id === input.restartOfSessionId) ??
    data[0];
  return held?.linear_issue_id ?? identifier;
}

/**
 * The caller supplies an authenticated member and a reader authorized for their restart source.
 * A browser-selected factory is an exact admission target. Omitted scope
 * selects the workspace's default factory.
 */
export async function createSessionCommand({
  actor,
  payload,
  reader,
  wake,
}: {
  actor: { member: WorkspaceAccessContext["currentMember"]; workspaceId: string };
  payload: Omit<CreateSessionPayload, "workspaceId">;
  reader: Pick<SupabaseClient<Database>, "from">;
  /** Runs after the commit; the default waits for the wake to be delivered. */
  wake?: () => Promise<void>;
}): Promise<SessionCreationCommandResult> {
  const intent = { ...payload, workspaceId: actor.workspaceId };
  const normalized = normalizeCreateSessionPayload(intent);
  const { factoryId } = normalized;
  const memberId = actor.member.id;
  if (normalized.autoApprovePlanStage && !factoryId) {
    return creationFailure("invalid_input", "Choose a factory to auto-approve the plan stage.");
  }
  if (factoryId && !normalized.requestId) {
    return creationFailure(
      "invalid_input",
      "A creation request id is required to start a factory session.",
    );
  }
  const admin = createSupabaseAdminClient();
  const creationRequest = normalized.requestId
    ? { id: normalized.requestId, fingerprint: fingerprintSessionCreation(intent) }
    : undefined;
  if (creationRequest) {
    try {
      const existing = await findSessionCreationRequest({
        admin,
        commandFactoryId: factoryId ?? null,
        creationRequest,
        creatorMemberId: memberId,
        ...(normalized.autoApprovePlanStage ? { autoApprovePlanStage: true } : {}),
        ...(normalized.draftSpecification ? { draftSpecification: true } : {}),
        ...(normalized.workflowSelection
          ? { workflowSelection: normalized.workflowSelection }
          : {}),
        ...(normalized.restartOfSessionId
          ? { restartOfSessionId: normalized.restartOfSessionId }
          : {}),
        workspaceId: actor.workspaceId,
      });
      if (existing) {
        return { ok: true, session: existing };
      }
    } catch (error) {
      return creationRequestFailure(error);
    }
  }
  let pinned: Awaited<ReturnType<typeof loadActiveFactoryExecution>>;
  let repositoryFactoryId: string;
  let reviewedRouting = false;
  let pendingTitle: Promise<string | null> | undefined;
  try {
    const [factory] = await loadBrowserSessionFactories({
      supabase: reader,
      workspaceId: actor.workspaceId,
      member: actor.member,
      ...(factoryId ? { factoryId } : { defaultOnly: true }),
    });
    if (!factory) {
      return creationFailure(
        "not_found",
        "The selected factory is unavailable for session creation.",
      );
    }
    if (factory.status !== "active") {
      return creationFailure(
        "conflict",
        "Restore the archived factory before starting a session.",
        "factory_archived",
      );
    }
    // The model call is slow, so it overlaps the remaining checks. It starts only
    // once factory access is confirmed. A later refusal returns without awaiting
    // it, so a rejection must already be handled here.
    if (!intent.title?.trim() && !normalized.linearIssueId) {
      pendingTitle = generateSessionTitle(normalized.promptMd).catch(() => null);
    }
    pinned = factoryId
      ? await loadActiveFactoryExecution(reader, actor.workspaceId, factoryId)
      : await loadActiveFactoryExecution(admin, actor.workspaceId);
    repositoryFactoryId = factory.id;
    if (!factory.isDefault) {
      if (!pinned) {
        return creationFailure(
          "unready",
          "Publish a factory definition before starting a session here.",
          "factory_definition_required",
        );
      }
      if (normalized.linearIssueId) {
        return creationFailure(
          "invalid_input",
          "Direct Linear issue links are only available in the default factory. Enter a prompt to start here.",
        );
      }
      if (normalized.restartOfSessionId) {
        return creationFailure(
          "invalid_input",
          "Start a new session instead of restarting into this factory.",
        );
      }
    }
    if (pinned?.modelRouting) {
      const { data, error } = await selectReviewedFactoryRoutingActivation(admin, {
        workspaceId: actor.workspaceId,
        factoryId: pinned.factoryId,
        activationNumber: pinned.activationNumber,
      });
      if (error) throw error;
      reviewedRouting = Boolean(data);
    }
  } catch (error) {
    return creationFailure(
      "failed",
      getErrorMessage(error, "Wallie could not resolve the active factory definition."),
    );
  }
  if (
    (factoryId || normalized.factoryDefinitionDigest) &&
    normalized.factoryDefinitionDigest !== pinned?.canonicalDigest
  ) {
    return sessionOptionsChanged();
  }
  if (
    normalized.routingOverride &&
    (!reviewedRouting ||
      normalized.routingOverride.expectedActivationNumber !== pinned?.activationNumber)
  ) {
    return sessionOptionsChanged();
  }
  const stageScopedRouting = isStageScopedRouting(pinned?.modelRouting);
  if (normalized.routingOverride) {
    const { stageId } = normalized.routingOverride;
    if (stageScopedRouting && !stageId) {
      return creationFailure(
        "invalid_input",
        "This factory routes each stage separately. Choose the stage the routing override applies to.",
      );
    }
    if (!stageScopedRouting && stageId) {
      return creationFailure(
        "invalid_input",
        "This factory routes the whole session. Remove the stage from the routing override.",
      );
    }
    if (
      stageId &&
      normalized.selectedStageIds &&
      !normalized.selectedStageIds.some((selected) => selected.toLowerCase() === stageId)
    ) {
      return creationFailure(
        "invalid_input",
        "The routing override names a stage this session does not run.",
      );
    }
  }

  if (normalized.draftSpecification && !pinned?.implementationAgent) {
    return creationFailure(
      "unready",
      "The active factory definition must select a named agent to draft a specification.",
    );
  }
  // Reviewed intake resolves and authorizes the exact target inside its transaction.
  // Under per-stage routing a stage without a rule, or whose decision escalates,
  // runs unrouted, so the unrouted runtimes are checked here like an unrouted
  // factory's; the database still checks each routed target at admission.
  const routingAdmission = reviewedRouting && !stageScopedRouting ? pinned : null;

  let requestedRepositoryId = normalized.githubRepositoryId?.toLowerCase() ?? null;
  if (normalized.restartOfSessionId) {
    let query = reader
      .from("sessions")
      .select("execute_pinned_definition")
      .eq("workspace_id", actor.workspaceId)
      .eq("id", normalized.restartOfSessionId);
    if (factoryId) query = query.eq("factory_id", factoryId);
    const { data: source, error } = await query.maybeSingle();
    if (error) return creationFailure("failed", error.message);
    if (!source) {
      return creationFailure("not_found", "The session to restart was not found.");
    }
    if (pinned && !requestedRepositoryId && source.execute_pinned_definition) {
      const { data: admission, error: admissionError } = await admin
        .from("session_factory_admission_inputs")
        .select("github_repository_id")
        .eq("workspace_id", actor.workspaceId)
        .eq("session_id", normalized.restartOfSessionId)
        .maybeSingle();
      if (admissionError) {
        return creationFailure("failed", admissionError.message);
      }
      if (!admission?.github_repository_id) return sessionOptionsChanged();
      requestedRepositoryId = admission.github_repository_id;
    }
  }
  if (pinned) {
    requestedRepositoryId ??= pinned.repositoryId;
    if (!factoryWritableRepositoryIds(pinned).includes(requestedRepositoryId)) {
      return sessionOptionsChanged();
    }
  }
  const [onboardingResult, firstRunPrereqsResult, linearIssueResult] = await Promise.all([
    reader
      .from("workspace_onboarding")
      .select("status, selected_github_repository_id")
      .eq("workspace_id", actor.workspaceId)
      .maybeSingle(),
    routingAdmission
      ? Promise.resolve({ data: null, error: null })
      : loadSessionFirstRunPrerequisites({
          admin,
          workspaceId: actor.workspaceId,
          ...(pinned ? { pinned } : {}),
        }).then(
          (data) => ({ data, error: null }),
          (error: unknown) => ({ data: null, error }),
        ),
    normalized.linearIssueId
      ? loadWorkspaceLinearIssue({
          admin,
          issueIdentifier: normalized.linearIssueId,
          workspaceId: actor.workspaceId,
        }).then(
          (data) => ({ data, error: null }),
          (error: unknown) => ({ data: null, error }),
        )
      : Promise.resolve({ data: null, error: null }),
  ]);
  const { data: onboardingRow, error: onboardingError } = onboardingResult;
  if (onboardingError) {
    return creationFailure("failed", onboardingError.message);
  }
  if (onboardingRow?.status !== "completed") {
    return creationFailure(
      "conflict",
      "Complete workspace setup before starting a session.",
      factoryId ? "workspace_setup_required" : undefined,
    );
  }

  if (linearIssueResult.error) {
    return creationFailure(
      "unready",
      getErrorMessage(linearIssueResult.error, "Wallie could not load that Linear issue."),
    );
  }

  const linearIssue = linearIssueResult.data;

  let githubRepositoryId: string | null = null;
  let repositoryForPreflight: WallieSessionRepository | null = null;
  try {
    if (requestedRepositoryId) {
      const repository = await loadSessionRepositoryById({
        admin,
        factoryId: repositoryFactoryId,
        repositoryId: requestedRepositoryId,
        requireActive: true,
        workspaceId: actor.workspaceId,
      });

      if (!repository) {
        if (pinned) {
          if (!factoryId) return sessionOptionsChanged();
          return creationFailure(
            "unready",
            "Reconnect the selected writable repository or choose another repository in this factory.",
            "factory_repository_unavailable",
          );
        }
        return creationFailure(
          "invalid_input",
          factoryId
            ? "The repository is not available in the selected factory."
            : "Repository is not available for this workspace.",
        );
      }

      githubRepositoryId = repository.id;
      repositoryForPreflight = repository;
    } else if (!factoryId) {
      const { configuredRepository, sessionRepository } = await loadDefaultSessionRepository({
        admin,
        factoryId: repositoryFactoryId,
        onboardingRepositoryId: onboardingRow.selected_github_repository_id,
        workspaceId: actor.workspaceId,
      });

      githubRepositoryId = sessionRepository?.id ?? null;
      // Prefer the session pin when active; otherwise keep the configured
      // (possibly archived) candidate so first-run preflight can block create.
      repositoryForPreflight = sessionRepository ?? configuredRepository;
    }
  } catch (error) {
    return creationFailure(
      "failed",
      getErrorMessage(error, "Wallie could not resolve a session repository."),
    );
  }

  let agentConfig;
  try {
    if (routingAdmission) {
      agentConfig = routingAdmission.agent;
    } else {
      if (pinned) {
        await assertSessionFactoryCredentialReady({
          admin,
          creatorMemberId: memberId,
          definition: pinned,
          factoryId: pinned.factoryId,
          workspaceId: actor.workspaceId,
        });
      }
      if (firstRunPrereqsResult.error || !firstRunPrereqsResult.data) {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- frozen: rethrows a Supabase error typed without Error
        throw firstRunPrereqsResult.error ?? new Error("Wallie is not ready to run.");
      }
      agentConfig = assertSessionFirstRunReady({
        ...firstRunPrereqsResult.data,
        repository: repositoryForPreflight,
      });
      // Stages with their own runtime need a current check for that runtime too.
      const stageRuntimes =
        pinned && hasStageAgentOverrides(pinned) ? factoryDefinitionRuntimes(pinned).slice(1) : [];
      for (const runtime of [agentConfig, ...stageRuntimes]) {
        await assertSessionSandboxCapabilityReady({
          admin,
          agentConfig: runtime,
          ...(pinned ? { definitionDigest: pinned.canonicalDigest } : {}),
          repository: repositoryForPreflight,
          sandboxConnection: firstRunPrereqsResult.data.vercelSandboxConnection,
          workspaceId: actor.workspaceId,
        });
      }
    }
  } catch (error) {
    if (error instanceof WallieActionError) {
      if (factoryId && pinned?.executionGrant && error.code === "factory_credential_unavailable") {
        return creationFailure("unready", error.message, "factory_execution_unready");
      }
      return { ok: false, failure: { kind: "wallie_action", cause: error } };
    }
    return creationFailure("failed", getErrorMessage(error, "Wallie is not ready to run."));
  }

  let linearIssueId = normalized.linearIssueId;
  try {
    if (linearIssue) {
      linearIssueId = await resolveLinkedIssueId({
        admin,
        issue: linearIssue,
        restartOfSessionId: normalized.restartOfSessionId,
        workspaceId: actor.workspaceId,
      });
    }
    const confirmedRequest = creationRequest ?? {
      id: crypto.randomUUID(),
      fingerprint: fingerprintSessionCreation(intent),
    };
    const title =
      linearIssue?.title ??
      (intent.title?.trim() ||
        (await (pendingTitle ?? generateSessionTitle(normalized.promptMd))) ||
        normalized.title);
    const result = await createSessionWithFirstJob({
      admin,
      attachmentIds: normalized.attachmentIds,
      commandFactoryId: factoryId ?? null,
      creationRequest: confirmedRequest,
      creatorMemberId: memberId,
      factoryDefinitionDigest: pinned?.canonicalDigest ?? null,
      ...(normalized.autoApprovePlanStage ? { autoApprovePlanStage: true } : {}),
      ...(normalized.draftSpecification ? { draftSpecification: true } : {}),
      githubRepositoryId,
      linearIssueId,
      linearIssueUrl: linearIssue?.url ?? normalized.linearIssueUrl,
      modelName: agentConfig.model,
      modelProvider: agentConfig.provider,
      promptMd: normalized.promptMd || linearIssue?.description.trim() || linearIssue?.title || "",
      ...(normalized.restartOfSessionId
        ? { restartOfSessionId: normalized.restartOfSessionId }
        : {}),
      ...(normalized.routingOverride ? { routingOverride: normalized.routingOverride } : {}),
      ...(normalized.workflowSelection ? { workflowSelection: normalized.workflowSelection } : {}),
      selectedStageIds: normalized.selectedStageIds,
      title,
      wake,
      workspaceId: actor.workspaceId,
    });

    return { ok: true, session: result };
  } catch (error) {
    switch (errorCode(error)) {
      case "P0011":
        return creationFailure(
          "conflict",
          "Restore the archived factory before starting a session.",
          "factory_archived",
        );
      case "42501":
        return factoryAccessDenied();
      case "P0005":
        return creationRequestFailure(error);
      case "PT404":
        return creationFailure(
          "not_found",
          normalized.restartOfSessionId
            ? "The session to restart was not found."
            : "Session not found.",
        );
      case "PT422":
        return creationFailure(
          "unready",
          getErrorMessage(error, "The pinned factory is not ready to start."),
          factoryId ? "factory_execution_unready" : undefined,
        );
      case "PT409":
        if (normalized.routingOverride || normalized.workflowSelection) {
          return sessionOptionsChanged();
        }
        if (pinned?.executionGrant) {
          return creationFailure(
            "conflict",
            "Factory execution grant access is changing. Retry session creation.",
          );
        }
        return creationFailure("conflict", "Factory access is changing. Retry session creation.");
      case "P0002":
        return creationFailure(
          "conflict",
          getErrorMessage(error, "Workspace pipeline is not configured."),
          factoryId
            ? pinned
              ? "factory_execution_unready"
              : "factory_pipeline_unavailable"
            : undefined,
        );
      case "P0003":
        return sessionOptionsChanged();
      case "P0004":
        return creationFailure(
          "conflict",
          "One or more session images expired or changed. Remove them and upload again.",
          "session_attachments_changed",
        );
      case "23505":
        if (getErrorMessage(error, "").includes("sessions_workspace_linear_issue_idx")) {
          return creationFailure(
            "conflict",
            `This Linear issue already has a session. Search for ${linearIssueId} to find it.`,
            "linear_issue_already_linked",
          );
        }
        break;
      default:
        break;
    }

    if (error instanceof WallieActionError) {
      return { ok: false, failure: { kind: "wallie_action", cause: error } };
    }
    return creationFailure(
      "failed",
      getErrorMessage(error, "Wallie could not queue the first run."),
    );
  }
}

function creationRequestFailure(error: unknown) {
  switch (errorCode(error)) {
    case "42501":
      return factoryAccessDenied();
    case "P0003":
      return sessionOptionsChanged();
    case "P0005":
      return creationFailure(
        "conflict",
        "This request already created a session with different input. Retry the original request to recover it.",
        "session_request_conflict",
      );
    case "PT404":
      return creationFailure("not_found", "Session not found.");
    case "PT409":
      return creationFailure("conflict", "Factory access is changing. Retry session creation.");
    default:
      return creationFailure(
        "failed",
        getErrorMessage(error, "Wallie could not check this creation request. Try again."),
      );
  }
}
