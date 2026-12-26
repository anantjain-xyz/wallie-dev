import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { mintSandboxRepositoryToken } from "@/features/github/sandbox-token";
import type { Database, Tables } from "@/lib/supabase/database.types";
import type { AgentRunUsage } from "@/lib/agent-runner/types";
import { uploadWorkspaceObject } from "@/lib/workspaces/resource-operations";

import {
  errorClassName,
  SOURCE_CHECKPOINT_BUCKET,
  SourceCaptureError,
  type SourceCaptureFailure,
  type SourceCaptureStep,
  type SourceCheckpoint,
} from "./source-checkpoint";

type AdminClient = SupabaseClient<Database>;
export type SourceDelivery = Tables<"session_source_deliveries">;

/** The part of the attempt that was preserving source when it failed. */
export type SourcePreservationStage = "capture" | "validation" | "prepare";

/**
 * A secret-free description of an untyped preservation failure: fixed codes,
 * an exit status, and an error class name or SQLSTATE. Never a message.
 */
export type SourcePreservationDiagnostic = {
  stage: SourcePreservationStage;
  failure: SourceCaptureFailure["kind"] | "record" | "unexpected";
  step?: SourceCaptureStep | "unknown";
  exitCode?: number;
  errorName?: string;
};

const SAFE_DIAGNOSTIC_NAME = /^(?:[A-Za-z][A-Za-z0-9_]{0,63}|[0-9A-Z]{5})$/;

function formatDiagnostic(diagnostic: SourcePreservationDiagnostic): string {
  const fields = [`stage=${diagnostic.stage}`, `failure=${diagnostic.failure}`];
  if (diagnostic.step) fields.push(`step=${diagnostic.step}`);
  if (Number.isSafeInteger(diagnostic.exitCode)) fields.push(`exit=${diagnostic.exitCode}`);
  if (diagnostic.errorName && SAFE_DIAGNOSTIC_NAME.test(diagnostic.errorName))
    fields.push(`error=${diagnostic.errorName}`);
  return ` Diagnostic: ${fields.join(" ")}.`;
}

/**
 * Fixed text: the refused path is never named. internal.terminal_run_failure
 * classifies stored errors by their opening words, so keep the first sentence.
 */
const RESERVED_PATH_REASON =
  "Source checkpoint could not be recorded. " +
  "The branch adds or edits a file at a path Wallie reserves: anything under a .claude/, .codex/ or .cursor/ directory, a local environment or credential file such as .env, or another agent runtime file. " +
  "This includes files brought in by a merge and commits that were later reverted. " +
  "Leave those files unchanged when retrying, or change them outside Wallie. ";

/** No raw source or transport error is safe to include in logs or run history. */
export class SourcePreservationError extends Error {
  constructor(
    durable = false,
    reason?: "lfs" | "gitlink" | "unsafe-runtime" | "reserved-path" | "content-transform",
    readonly diagnostic?: SourcePreservationDiagnostic,
  ) {
    super(
      (reason === "unsafe-runtime"
        ? "Runtime prompt or credential material cannot be included in a code checkpoint. Remove it before retrying. "
        : reason === "lfs"
          ? "Changed Git LFS files require external payload storage and cannot be checkpointed. "
          : reason === "gitlink"
            ? "Changed Git submodules require separate object storage and cannot be checkpointed. "
            : reason === "content-transform"
              ? "Git content filters or normalization attributes cannot be included in a verified checkpoint. Remove those transformations before retrying. "
              : reason === "reserved-path"
                ? RESERVED_PATH_REASON
                : "Source checkpoint could not be recorded. ") +
        "No artifact was published. " +
        (durable
          ? "The durable checkpoint is retained for recovery."
          : "The sandbox is retained until its provider expiry for recovery.") +
        (diagnostic ? formatDiagnostic(diagnostic) : ""),
    );
    this.name = "SourcePreservationError";
  }
}

/** Reduce a preservation failure to its stage, fixed failure codes and error class. */
export function sourcePreservationDiagnostic(
  stage: SourcePreservationStage,
  error: unknown,
): SourcePreservationDiagnostic {
  if (error instanceof SourceCaptureError) {
    const { kind, ...detail } = error.failure;
    return { stage, failure: kind, ...detail };
  }
  if (error instanceof SourcePreservationError && error.diagnostic) return error.diagnostic;
  return { stage, failure: "unexpected", errorName: errorClassName(error) };
}

function abortable<Q extends { abortSignal(signal: AbortSignal): Q }>(
  request: Q,
  signal: AbortSignal | undefined,
): Q {
  return signal ? request.abortSignal(signal) : request;
}

/** PostgREST reports SQLSTATE or PGRST codes; its message and details may echo inputs. */
function databaseErrorCode(error: { code?: unknown }): string | undefined {
  return typeof error.code === "string" && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(error.code)
    ? error.code
    : undefined;
}

export async function prepareSourceDelivery(input: {
  admin: AdminClient;
  baseBranch: string;
  checkpoint: SourceCheckpoint;
  onDurable: () => void;
  /** The artifact intent recorded with the source in the same transaction. */
  publication: {
    expectedArtifactVersion: number;
    artifactMarkdown: string;
    deadlineAt?: string;
    usage?: AgentRunUsage;
  };
  repositoryId: string;
  runId: string;
  signal?: AbortSignal;
  workspaceId: string;
}): Promise<boolean> {
  const { checkpoint } = input;
  let checkpointPath = "";
  let fallback = "";
  input.signal?.throwIfAborted();
  if (checkpoint.kind === "bundle") {
    // The deterministic key also identifies an uploaded object if the worker
    // dies before recording its source. Workspace deletion sweeps the prefix.
    const path = `${input.workspaceId}/${input.runId}.bundle`;
    try {
      const { error } = await uploadWorkspaceObject(input.admin, {
        bucket: SOURCE_CHECKPOINT_BUCKET,
        bytes: checkpoint.bytes,
        contentType: "application/octet-stream",
        path,
        signal: input.signal,
        workspaceId: input.workspaceId,
      });
      if (error) throw new Error("Upload failed.");
      checkpointPath = path;
    } catch {
      input.signal?.throwIfAborted();
      // The bounded fallback is private DB data, never a log or diagnostic.
      fallback = checkpoint.bytes.toString("base64");
    }
  } else input.onDurable();
  input.signal?.throwIfAborted();
  // The source record and the full artifact intent are saved in one
  // transaction, so a later ambiguous response can recover from that receipt.
  const args = {
    p_run_id: input.runId,
    p_repository_id: input.repositoryId,
    p_base_branch: input.baseBranch,
    p_base_sha: checkpoint.baseSha,
    p_head_sha: checkpoint.headSha,
    p_checkpoint_path: checkpointPath,
    p_bundle_sha256: checkpoint.kind === "bundle" ? checkpoint.sha256 : "",
    p_bundle_base64: fallback,
    p_expected_artifact_version: input.publication.expectedArtifactVersion,
    p_artifact_md: input.publication.artifactMarkdown,
    ...(input.publication.deadlineAt ? { p_deadline_at: input.publication.deadlineAt } : {}),
    ...(input.publication.usage
      ? {
          p_input_tokens: input.publication.usage.inputTokens,
          p_output_tokens: input.publication.usage.outputTokens,
        }
      : {}),
  };
  const { data, error } = await abortable(
    input.admin.rpc("prepare_run_source_and_checkpoint_publication", args),
    input.signal,
  );
  if (error)
    throw new SourcePreservationError(checkpoint.kind === "unchanged", undefined, {
      stage: "prepare",
      failure: "record",
      errorName: databaseErrorCode(error),
    });
  if (data === true && checkpoint.kind === "bundle") input.onDurable();
  input.signal?.throwIfAborted();
  return data === true;
}

export async function resolveSourceDeliveryRepository<
  T extends Pick<SourceDelivery, "repository_id" | "workspace_id" | "repository_full_name">,
>(
  admin: AdminClient,
  delivery: T,
  signal: AbortSignal,
  purpose: "checkout" | "execution" = "execution",
) {
  if (!delivery.repository_id) throw new Error("Source repository connection is unavailable.");
  const { data: repository, error: repositoryError } = await admin
    .from("github_repositories")
    .select("full_name, github_installation_id, repo_id, is_archived")
    .eq("id", delivery.repository_id)
    .eq("workspace_id", delivery.workspace_id)
    .abortSignal(signal)
    .maybeSingle();
  signal.throwIfAborted();
  if (
    repositoryError ||
    !repository ||
    repository.is_archived ||
    !Number.isSafeInteger(repository.repo_id) ||
    repository.repo_id <= 0 ||
    !/^[\w.-]+\/[\w.-]+$/.test(repository.full_name)
  )
    throw new Error("Source repository connection is unavailable.");
  const { data: installation, error: installationError } = await admin
    .from("github_installations")
    .select("installation_id")
    .eq("id", repository.github_installation_id)
    .eq("workspace_id", delivery.workspace_id)
    .eq("suspended", false)
    .abortSignal(signal)
    .maybeSingle();
  signal.throwIfAborted();
  if (installationError || !installation) throw new Error("Source installation is unavailable.");
  const token = await mintSandboxRepositoryToken({
    installationId: installation.installation_id,
    repositoryFullName: repository.full_name,
    repositoryId: repository.repo_id,
    purpose,
    signal,
  });
  signal.throwIfAborted();
  const response = await fetch(`https://api.github.com/repos/${repository.full_name}`, {
    signal,
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Wallie",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok)
    throw new Error("Source repository identity could not be verified.", {
      cause: { status: response.status },
    });
  const current = (await response.json()) as { id?: number; full_name?: string };
  signal.throwIfAborted();
  if (
    current.id !== repository.repo_id ||
    current.full_name?.toLowerCase() !== repository.full_name.toLowerCase()
  )
    throw new Error("Source repository identity changed.");
  return {
    token,
    repositoryNumericId: repository.repo_id,
    delivery: {
      ...delivery,
      installation_id: installation.installation_id,
      repository_full_name: repository.full_name,
    },
  };
}

export async function readSourceDeliveryBundle(
  admin: AdminClient,
  delivery: SourceDelivery,
  signal: AbortSignal,
): Promise<Buffer> {
  let bytes: Buffer;
  if (delivery.bundle_base64) bytes = Buffer.from(delivery.bundle_base64, "base64");
  else {
    if (!delivery.checkpoint_path) throw new Error("Source checkpoint is unavailable.");
    const { data, error } = await admin.storage
      .from(SOURCE_CHECKPOINT_BUCKET)
      .download(delivery.checkpoint_path);
    signal.throwIfAborted();
    if (error || !data) throw new Error("Source checkpoint is unavailable.");
    bytes = Buffer.from(await data.arrayBuffer());
  }
  return bytes;
}
