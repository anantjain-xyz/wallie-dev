import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Tables } from "@/lib/supabase/database.types";
import { listRunningSandboxes, redactSandboxProviderError, stopSandboxById } from "@/lib/sandbox";
import { STALE_SANDBOX_CAPABILITY_CHECK_MS } from "@/lib/sandbox-capabilities/constants";
import { loadAllConnectedSandboxConnections } from "@/lib/sandbox-connections/server";
import { loadSandboxProtectedJobAttempts } from "@/lib/sandbox-connections/run-cleanup-ownership";
import type { SandboxConnection } from "@/lib/sandbox/types";
import { getSandboxProviderContract } from "@/lib/sandbox/provider-contract";
import type { RecoveryEvent } from "@/lib/worker/recovery-events";

type AdminClient = SupabaseClient<Database>;
type AgentRunSandboxRow = Pick<
  Tables<"agent_runs">,
  | "agent_job_id"
  | "attempt_count"
  | "id"
  | "sandbox_id"
  | "session_id"
  | "status"
  | "source_recovery_required"
>;
/** The run that recorded a sandbox, for recovery event context. */
type SandboxOwner = { jobId?: string; runId: string; sessionId: string };
type CapabilityCheckSandboxRow = Pick<
  Tables<"sandbox_capability_checks">,
  "checked_at" | "sandbox_id" | "status"
>;
type CodexAuthFlowSandboxRow = Pick<
  Tables<"codex_device_auth_flows">,
  "expires_at" | "sandbox_id" | "status"
>;

/** What the reaper observed for one workspace sandbox connection. */
export type SandboxReapConnectionOutcome =
  | {
      status: "listed";
      provider: SandboxConnection["provider"];
      workspaceId: string;
      /** Sandboxes the provider returned as active for this connection. */
      activeProviderCount: number;
      /** Orphans the provider confirmed stopped. */
      stopped: number;
      /** Orphans whose stop call failed; they stay running until the next sweep. */
      stopFailed: number;
    }
  | {
      status: "list_failed";
      provider: SandboxConnection["provider"];
      workspaceId: string;
      /** Provider error with the connection's credentials redacted, or why they cannot be read. */
      error: string;
    };

export interface SandboxReapResult {
  /** Sandbox IDs the provider confirmed stopped because no active run owns them. */
  reapedSandboxIds: string[];
  /** Total sandbox IDs the provider returned as active. */
  activeProviderCount: number;
  /** Orphan stop calls that failed across all connections. */
  stopFailed: number;
  /** Connections whose sandboxes could not be listed (for example a revoked or undecryptable key). */
  listFailed: number;
  /** One entry per connection the reaper attempted to list. */
  connections: SandboxReapConnectionOutcome[];
  /** Set when a connection's ownership could not be read, so its orphans were not checked. */
  incomplete?: true;
  /** Recovery events in the order they happened; emit them with `emitRecoveryEvents`. */
  events: RecoveryEvent[];
}

/**
 * The reaper's grace window. A sandbox younger than this is left alone even
 * if no `agent_runs` row references it yet — there is a brief window between
 * `Sandbox.create` resolving and the processor inserting the linked
 * `agent_runs` row, and we don't want the reaper to race that gap and stop a
 * fresh sandbox.
 */
const DEFAULT_REAP_GRACE_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Find Wallie-labelled sandboxes that are still active in a provider but whose
 * owning `agent_runs` row has finished and stop them.
 *
 * The processor's `finally` block handles the happy path; the reaper exists
 * to recover from `process.exit()` mid-stage, when that `finally` never
 * runs. The stall sweep also tries to stop the sandbox when it errors out a
 * stuck run. Codex device sign-in leaves its flow row in place when it can't
 * stop its sandbox, so the reaper retries that stop too. Unknown provider
 * sandboxes may belong to other consumers, so the reaper only stops IDs Wallie
 * previously recorded for this connection revision.
 */
export async function reapOrphanSandboxes(
  admin: AdminClient,
  opts: { graceMs?: number } = {},
): Promise<SandboxReapResult> {
  const graceMs = opts.graceMs ?? DEFAULT_REAP_GRACE_MS;
  const result: SandboxReapResult = {
    activeProviderCount: 0,
    connections: [],
    events: [],
    listFailed: 0,
    reapedSandboxIds: [],
    stopFailed: 0,
  };

  const connections = await loadAllConnectedSandboxConnections(admin);

  if (connections.length === 0) {
    return result;
  }

  const ageCutoff = Date.now() - graceMs;

  for (const connection of connections) {
    const { workspaceId } = connection;
    const provider = "error" in connection ? connection.provider : connection.connection.provider;
    if (getSandboxProviderContract(provider).reaper.state === "unsupported") {
      continue;
    }
    // A failed listing (revoked key, provider outage) is not "nothing running".
    const reportListFailure = (error: string) => {
      result.listFailed += 1;
      result.connections.push({ error, provider, status: "list_failed", workspaceId });
      result.events.push({ event: "sandbox_list_failed", error, provider, workspaceId });
    };
    if ("error" in connection) {
      reportListFailure(connection.error);
      continue;
    }
    let providerSandboxes: Awaited<ReturnType<typeof listRunningSandboxes>>;
    try {
      providerSandboxes = await listRunningSandboxes({
        connection: connection.connection,
        workspaceId,
      });
    } catch (error) {
      reportListFailure(redactSandboxProviderError(error, connection.connection));
      continue;
    }
    result.activeProviderCount += providerSandboxes.length;
    const outcome: Extract<SandboxReapConnectionOutcome, { status: "listed" }> = {
      activeProviderCount: providerSandboxes.length,
      provider,
      status: "listed",
      stopFailed: 0,
      stopped: 0,
      workspaceId,
    };
    result.connections.push(outcome);

    // Drop sandboxes inside the grace window — the processor may still be
    // mid-INSERT for the corresponding agent_runs row.
    const candidates = providerSandboxes.filter((s) => s.createdAt <= ageCutoff);

    if (candidates.length === 0) {
      continue;
    }

    // Cross-reference: which IDs are known to Wallie for this exact provider
    // connection, and which still have active runs/checks/jobs?
    const candidateIds = candidates.map((s) => s.id);
    const connectionState = await loadKnownConnectionSandboxState({
      admin,
      candidateIds,
      connection: connection.connection,
      workspaceId: connection.workspaceId,
    });

    if (!connectionState) {
      result.incomplete = true;
      result.events.push({
        event: "sweep_incomplete",
        provider,
        reason: "sandbox_ownership_unreadable",
        sweep: "reaper",
        workspaceId,
      });
      continue;
    }

    const orphans = candidates.filter(
      (s) => connectionState.known.has(s.id) && !connectionState.active.has(s.id),
    );

    for (const orphan of orphans) {
      const owner = connectionState.owners.get(orphan.id);
      const entity = {
        ageMs: Date.now() - orphan.createdAt,
        provider,
        sandboxId: orphan.id,
        workspaceId,
        ...(owner ? { runId: owner.runId, sessionId: owner.sessionId } : {}),
        ...(owner?.jobId ? { jobId: owner.jobId } : {}),
      };
      try {
        await stopSandboxById(orphan.id, { connection: connection.connection, throwOnError: true });
      } catch (error) {
        outcome.stopFailed += 1;
        result.stopFailed += 1;
        result.events.push({
          ...entity,
          error: redactSandboxProviderError(error, connection.connection),
          event: "orphan_stop_failed",
        });
        continue;
      }
      outcome.stopped += 1;
      result.reapedSandboxIds.push(orphan.id);
      result.events.push({ ...entity, event: "orphan_reaped" });
    }
  }

  return result;
}

async function loadKnownConnectionSandboxState(input: {
  admin: AdminClient;
  candidateIds: string[];
  connection: SandboxConnection;
  workspaceId: string;
}): Promise<{
  active: Set<string>;
  known: Set<string>;
  owners: Map<string, SandboxOwner>;
} | null> {
  const [runResult, checkResult, authFlowResult] = await Promise.all([
    input.admin
      .from("agent_runs")
      .select(
        "id, session_id, sandbox_id, status, agent_job_id, attempt_count, source_recovery_required",
      )
      .eq("workspace_id", input.workspaceId)
      .eq("sandbox_provider", input.connection.provider)
      .eq("sandbox_connection_revision", input.connection.revision)
      .in("sandbox_id", input.candidateIds),
    input.admin
      .from("sandbox_capability_checks")
      .select("sandbox_id, status, checked_at")
      .eq("workspace_id", input.workspaceId)
      .eq("sandbox_provider", input.connection.provider)
      .eq("sandbox_connection_revision", input.connection.revision)
      .in("sandbox_id", input.candidateIds),
    input.admin
      .from("codex_device_auth_flows")
      .select("sandbox_id, status, expires_at")
      .eq("workspace_id", input.workspaceId)
      .eq("sandbox_provider", input.connection.provider)
      .eq("sandbox_connection_revision", input.connection.revision)
      .in("sandbox_id", input.candidateIds),
  ]);

  if (runResult.error) {
    console.error("[sandbox-reaper] failed to load known runs", {
      error: runResult.error.message,
    });
    return null;
  }
  if (checkResult.error) {
    console.error("[sandbox-reaper] failed to load known capability checks", {
      error: checkResult.error.message,
    });
    return null;
  }

  if (authFlowResult.error) {
    console.error("[sandbox-reaper] failed to load known Codex sign-in flows", {
      error: authFlowResult.error.message,
    });
    return null;
  }

  const runRows = (runResult.data ?? []) as AgentRunSandboxRow[];
  const checkRows = (checkResult.data ?? []) as CapabilityCheckSandboxRow[];
  const authFlowRows = (authFlowResult.data ?? []) as CodexAuthFlowSandboxRow[];
  const known = new Set<string>();
  const active = new Set<string>();
  const owners = new Map<string, SandboxOwner>();

  for (const row of runRows) {
    if (!row.sandbox_id) continue;
    known.add(row.sandbox_id);
    if (row.id && row.session_id) {
      owners.set(row.sandbox_id, {
        runId: row.id,
        sessionId: row.session_id,
        ...(row.agent_job_id ? { jobId: row.agent_job_id } : {}),
      });
    }
    if (isActiveRunStatus(row.status) || row.source_recovery_required) {
      active.add(row.sandbox_id);
    }
  }

  for (const row of checkRows) {
    if (!row.sandbox_id) continue;
    known.add(row.sandbox_id);
    if (isActiveCapabilityCheck(row)) {
      active.add(row.sandbox_id);
    }
  }

  for (const row of authFlowRows) {
    if (!row.sandbox_id) continue;
    known.add(row.sandbox_id);
    if (isActiveCodexAuthFlow(row)) {
      active.add(row.sandbox_id);
    }
  }

  const protectedJobAttempts = await loadProtectedJobAttempts(
    input.admin,
    runRows
      .map((row) => row.agent_job_id)
      .filter((jobId): jobId is string => typeof jobId === "string" && jobId.length > 0),
  );

  if (!protectedJobAttempts) {
    return null;
  }

  for (const row of runRows) {
    if (
      row.status === "success" &&
      row.sandbox_id &&
      row.agent_job_id &&
      row.attempt_count !== null &&
      protectedJobAttempts.get(row.agent_job_id) === row.attempt_count
    ) {
      active.add(row.sandbox_id);
    }
  }

  return { active, known, owners };
}

async function loadProtectedJobAttempts(
  admin: AdminClient,
  jobIds: string[],
): Promise<Map<string, number> | null> {
  try {
    return await loadSandboxProtectedJobAttempts(admin, jobIds);
  } catch (error) {
    console.error("[sandbox-reaper] failed to load protected job attempts", { error });
    return null;
  }
}

function isActiveRunStatus(status: Tables<"agent_runs">["status"]) {
  return status === "queued" || status === "started" || status === "running";
}

/**
 * A sign-in still waiting on its command, as `begin_sandbox_connection_mutation`
 * counts it. An authenticated flow has already read its auth cache, so its
 * sandbox is no longer needed.
 */
function isActiveCodexAuthFlow(row: CodexAuthFlowSandboxRow, now = Date.now()) {
  if (row.status !== "starting" && row.status !== "prompted") return false;
  const expiresAt = Date.parse(row.expires_at);
  return Number.isNaN(expiresAt) || expiresAt > now;
}

function isActiveCapabilityCheck(row: CapabilityCheckSandboxRow, now = Date.now()) {
  if (row.status !== "running") return false;
  const checkedAt = Date.parse(row.checked_at);
  if (Number.isNaN(checkedAt)) return true;
  return now - checkedAt <= STALE_SANDBOX_CAPABILITY_CHECK_MS;
}
