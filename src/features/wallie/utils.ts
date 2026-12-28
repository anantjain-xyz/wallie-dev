import type { Enums } from "@/lib/supabase/database.types";
import type {
  WallieBlockingReason,
  WallieSessionRepository,
  WallieRunMode,
  WallieVercelSandboxConnectionStatus,
} from "@/features/wallie/types";

export function inferWallieRunMode(githubRepositoryId: string | null | undefined): WallieRunMode {
  return githubRepositoryId ? "code" : "project";
}

export function parseWallieRunMode(value: string | null | undefined): WallieRunMode {
  if (value === "code" || value === "project") {
    return value;
  }

  return "project";
}

export function isWallieRunActiveStatus(status: Enums<"agent_run_status">) {
  return status === "queued" || status === "started" || status === "running";
}

export function isWallieRunTerminalStatus(status: Enums<"agent_run_status">) {
  return !isWallieRunActiveStatus(status);
}

export function canRetryWallieRun(status: Enums<"agent_run_status">, hasActiveRun: boolean) {
  return (status === "error" || status === "canceled") && !hasActiveRun;
}

export function getWallieSessionRunBlock(input: {
  archivedAt: string | null;
  phaseStatus: Enums<"pipeline_phase_status">;
}): { code: "session_archived" | "session_not_runnable"; message: string } | null {
  // Final approval also sets archivedAt, so check for completion first.
  if (input.phaseStatus === "approved") {
    return {
      code: "session_not_runnable",
      message: "This session is complete. There is nothing left to run.",
    };
  }

  if (input.archivedAt) {
    return {
      code: "session_archived",
      message: "This session is archived.",
    };
  }

  return null;
}

export function buildWallieBlockingReasons(input: {
  hasActiveRun: boolean;
  mode: WallieRunMode;
  repository: WallieSessionRepository | null;
  /** Set for a retry: a session can be created without a repository, but no run works without one. */
  requiresRepository?: boolean;
  requiresVercelSandbox?: boolean;
  vercelSandboxConnection: WallieVercelSandboxConnectionStatus;
}) {
  const reasons: WallieBlockingReason[] = [];
  const repositoryIsArchived = input.repository ? input.repository.isArchived : false;
  const requiresRepository = input.requiresRepository || input.mode === "code";
  const requiresVercelSandbox = input.requiresVercelSandbox ?? true;
  const sandboxConnection = input.vercelSandboxConnection;
  const sandboxLabel = sandboxConnection.providerLabel ?? "Sandbox provider";

  if (input.hasActiveRun) {
    reasons.push({
      code: "active_run",
      message:
        "A Wallie run is already queued or running for this session. Wait for it to finish before starting another run.",
    });
  }

  if (requiresRepository && !input.repository) {
    reasons.push({
      code: "repository_unavailable",
      // Without a recorded repository, linking one now would not reach the session.
      message:
        input.mode === "code"
          ? "This run requires a linked repository. Link a GitHub repository before retrying."
          : "This session has no GitHub repository. Start a new session with one.",
    });
  }

  if (requiresRepository && repositoryIsArchived) {
    reasons.push({
      code: "repository_archived",
      message: "Wallie cannot start a run against an archived repository.",
    });
  }

  if (!requiresVercelSandbox) {
    return reasons;
  }

  if (sandboxConnection.status === "missing") {
    reasons.push({
      code: "sandbox_connection_missing",
      message: "Connect a sandbox provider in workspace settings before starting Wallie runs.",
      provider: sandboxConnection.provider,
    });
  } else if (!sandboxConnection.connected) {
    reasons.push({
      code: "sandbox_connection_invalid",
      message:
        sandboxConnection.lastValidationError ??
        `The saved ${sandboxLabel} connection is invalid. Reconnect it in workspace settings.`,
      provider: sandboxConnection.provider,
    });
  }

  return reasons;
}
