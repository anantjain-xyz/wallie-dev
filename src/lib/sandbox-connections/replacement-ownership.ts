import type { SupabaseClient } from "@supabase/supabase-js";

import { MAX_WORKER_JOB_TIMEOUT_MS } from "@/env/worker";
import { hasRecoverableSandboxSource, listRunningSandboxes } from "@/lib/sandbox";
import type { SandboxConnection } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";
import { hasSandboxCleanupReceipt } from "./cleanup-receipts";

type AdminClient = SupabaseClient<Database>;

const MINUTE_MS = 60_000;
/** Covers the ten minutes Daytona adds to a requested lifetime, plus clock skew. */
const LIFETIME_MARGIN_MS = 15 * MINUTE_MS;
/** The longest lifetime Wallie requests for the sandboxes each table records. */
const SANDBOX_LIFETIME_MS = {
  agent_runs: MAX_WORKER_JOB_TIMEOUT_MS,
  codex_device_auth_flows: 30 * MINUTE_MS,
  sandbox_capability_checks: 30 * MINUTE_MS,
} as const;

export class SandboxReplacementAccountError extends Error {
  constructor() {
    super(
      "The new key cannot see sandboxes started with the saved key. Use a key from the same account, or try again after they expire.",
    );
    this.name = "SandboxReplacementAccountError";
  }
}

/**
 * Decide whether a replacement key may retire the sandboxes of a stored key
 * that the provider refuses.
 *
 * E2B and Daytona connections store no account identity, and a key from another
 * account sees every sandbox of the first one as already gone. Trust "not
 * found" only when the replacement can see at least one recorded sandbox, which
 * proves the account, or when each recorded sandbox is past the lifetime its
 * provider enforces. Finished runs without recoverable source are not asked
 * about: Wallie already stopped their sandboxes, keeps nothing in them, and
 * could not reach a leftover with the refused key either. `connection` holds the replacement credentials with the
 * stored revision. Callers hold the connection mutation lease.
 */
export async function assertReplacementOwnsSandboxes(input: {
  admin: AdminClient;
  connection: SandboxConnection;
  workspaceId: string;
}): Promise<void> {
  const unexpired = await loadUnexpiredSandboxIds(input);
  if (unexpired.size === 0) return;

  const visible = await listRunningSandboxes({
    connection: input.connection,
    workspaceId: input.workspaceId,
  });
  if (visible.some((sandbox) => unexpired.has(sandbox.id))) return;
  // The list leaves out stopped and archived sandboxes, which prove the account as well.
  for (const sandboxId of unexpired) {
    if (await hasRecoverableSandboxSource(sandboxId, input.connection)) return;
  }

  for (const sandboxId of unexpired) {
    const retired = await hasSandboxCleanupReceipt(input.admin, {
      connectionRevision: input.connection.revision,
      provider: input.connection.provider,
      sandboxId,
      workspaceId: input.workspaceId,
    });
    if (!retired) throw new SandboxReplacementAccountError();
  }
}

async function loadUnexpiredSandboxIds({
  admin,
  connection,
  workspaceId,
}: {
  admin: AdminClient;
  connection: SandboxConnection;
  workspaceId: string;
}) {
  const now = Date.now();
  const ids = new Set<string>();
  for (const table of [
    "agent_runs",
    "sandbox_capability_checks",
    "codex_device_auth_flows",
  ] as const) {
    // The ID is written after the provider creates the sandbox, so the row's
    // last write bounds when the lifetime started.
    const cutoff = new Date(now - SANDBOX_LIFETIME_MS[table] - LIFETIME_MARGIN_MS).toISOString();
    let afterId: string | null = null;
    while (true) {
      let query = admin
        .from(table)
        .select("id, sandbox_id")
        .eq("workspace_id", workspaceId)
        .eq("sandbox_provider", connection.provider)
        .eq("sandbox_connection_revision", connection.revision)
        .not("sandbox_id", "is", null)
        .gt("updated_at", cutoff)
        .order("id")
        .limit(100);
      if (table === "agent_runs") {
        query = query.or("status.in.(queued,started,running),source_recovery_required.is.true");
      }
      if (afterId) query = query.gt("id", afterId);
      const { data, error } = await query;
      if (error) throw error;
      for (const row of data ?? []) {
        if (row.sandbox_id && !row.sandbox_id.startsWith("provisioning:")) ids.add(row.sandbox_id);
      }
      if (!data || data.length < 100) break;
      afterId = data[data.length - 1]!.id;
    }
  }

  const { data: operations, error } = await admin
    .from("workspace_resource_operations")
    .select("resource_id")
    .eq("workspace_id", workspaceId)
    .eq("kind", "sandbox")
    .eq("provider", connection.provider)
    .eq("connection_revision", connection.revision)
    .not("resource_id", "is", null)
    .gt("recovery_after", new Date(now).toISOString());
  if (error) throw error;
  for (const { resource_id: sandboxId } of operations ?? []) if (sandboxId) ids.add(sandboxId);
  return ids;
}
