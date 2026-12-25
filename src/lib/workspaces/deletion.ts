import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { findSandboxAcquisition, stopSandboxById } from "@/lib/sandbox";
import { loadWorkspaceSandboxConnection } from "@/lib/sandbox-connections/server";
import type { SandboxConnection, SandboxProvider } from "@/lib/sandbox/types";
import type { Database, Tables } from "@/lib/supabase/database.types";
import { stopWorkspaceProviderSandboxes } from "@/lib/vercel-sandbox/teardown";
import { redactedLogError } from "@/lib/worker/log-error";

type AdminClient = SupabaseClient<Database>;

/** Delete the first page repeatedly, so removals cannot shift unseen objects. */
export async function removeWorkspaceStoragePrefix(
  admin: AdminClient,
  bucketName: string,
  prefix: string,
): Promise<void> {
  const bucket = admin.storage.from(bucketName);
  while (true) {
    const { data, error } = await bucket.list(prefix, {
      limit: 100,
      sortBy: { column: "name", order: "asc" },
    });
    if (error) throw error;
    if (!data?.length) return;
    const objects: string[] = [];
    for (const object of data) {
      const path = `${prefix}/${object.name}`;
      if (object.id === null) await removeWorkspaceStoragePrefix(admin, bucketName, path);
      else objects.push(path);
    }
    if (objects.length) {
      const { error: removeError } = await bucket.remove(objects);
      if (removeError) throw removeError;
    }
  }
}

/** A provider that is down must not hold a delete request, or the workspaces after this one. */
const FAILING_CLEANUP_TIME_LIMIT_MS = 60_000;

type ReservationCleanupOptions = { recoverOnly?: boolean; replacement?: SandboxConnection };

/** Returns false while the reservation's creator may still publish a resource. */
async function cleanupResourceReservation(
  admin: AdminClient,
  workspaceId: string,
  operation: Tables<"workspace_resource_operations">,
  { recoverOnly, replacement }: ReservationCleanupOptions,
): Promise<boolean> {
  const recoveryDue = Date.parse(operation.recovery_after) <= Date.now();
  if (recoverOnly && !operation.settled_at && !recoveryDue) return true;
  if (
    operation.kind === "sandbox" &&
    (operation.resource_id || (recoveryDue && operation.connection_revision))
  ) {
    const connection =
      operation.provider === "fake"
        ? null
        : replacement
          ? { connection: replacement }
          : await loadWorkspaceSandboxConnection(
              admin,
              workspaceId,
              operation.provider as SandboxProvider,
            );
    if (operation.provider !== "fake" && !connection) {
      throw new Error("Workspace sandbox cleanup credentials are unavailable.");
    }
    if (
      operation.connection_revision &&
      operation.connection_revision !== connection?.connection.revision
    ) {
      throw new Error("Workspace sandbox cleanup connection changed.");
    }
    const ids = operation.resource_id
      ? [operation.resource_id]
      : connection
        ? await findSandboxAcquisition(
            { operationId: operation.id, workspaceId },
            connection.connection,
          )
        : [];
    for (const sandboxId of ids) {
      await stopSandboxById(sandboxId, {
        connection: connection?.connection,
        throwOnError: true,
      });
      if (connection && operation.connection_revision) {
        const { data, error } = await admin.rpc("record_workspace_sandbox_acquisition_stop", {
          p_operation_id: operation.id,
          p_sandbox_id: sandboxId,
        });
        if (error) throw error;
        if (!data) throw new Error("Could not record cleanup receipt.");
      }
    }
    if (connection && operation.connection_revision) {
      const { data, error } = await admin.rpc("settle_factory_workflow_sandbox_acquisition", {
        p_operation_id: operation.id,
        p_stopped_sandbox_ids: ids,
      });
      if (error) throw error;
      if (!data) throw new Error("Could not reconcile workflow sandbox acquisition.");
    }
    // An empty lookup after the recovery horizon releases the expiry
    // reservation. Only a known, stopped handle can support a stop receipt.
  } else if (!operation.settled_at && !recoveryDue) {
    // A creator may still publish a sandbox ID or finish an upload. Keep
    // the workspace, provider credentials, and prefix until it settles.
    return false;
  }
  if (operation.kind === "upload" && operation.resource_id && operation.storage_bucket) {
    if (operation.storage_bucket === "factory-workflow-join-conflicts") {
      const { data: claimed, error: claimError } = await admin.rpc(
        "claim_factory_workflow_join_conflict_cleanup",
        {
          p_workspace_id: workspaceId,
          p_operation_id: operation.id,
          p_path: operation.resource_id,
        },
      );
      if (claimError) throw claimError;
      if (!claimed) {
        return false;
      }
    } else if (
      (operation.storage_bucket === "session-source-checkpoints" &&
        (/\/[a-f0-9-]{36}-retry-\d+-[a-f0-9-]{36}\.bundle$/.test(operation.resource_id) ||
          /\/benchmark\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9]{64}\.bundle$/.test(
            operation.resource_id,
          ))) ||
      (operation.storage_bucket === "session-validation-evidence" &&
        /\/browser\/[a-f0-9-]{36}\.(?:png|webm)$/.test(operation.resource_id))
    ) {
      // Evidence can acquire ownership after the initial scan.
      // Claim the reservation before touching Storage to fence delayed uploads.
      const now = new Date().toISOString();
      const { data: claimed, error: claimError } = await admin
        .from("workspace_resource_operations")
        .update({ settled_at: now })
        .eq("id", operation.id)
        .eq("workspace_id", workspaceId)
        .eq("resource_id", operation.resource_id)
        .or(`settled_at.not.is.null,recovery_after.lte.${now}`)
        .select("id")
        .maybeSingle();
      if (claimError) throw claimError;
      if (!claimed) return true;
    }
    const { error: removeError } = await admin.storage
      .from(operation.storage_bucket)
      .remove([operation.resource_id]);
    if (removeError) throw removeError;
  }
  let removal = admin.from("workspace_resource_operations").delete().eq("id", operation.id);
  // A late acquired ID must survive a cleanup based on an earlier NULL ID.
  removal =
    operation.resource_id === null
      ? removal.is("resource_id", null)
      : removal.eq("resource_id", operation.resource_id);
  const { error: removeError } = await removal;
  if (removeError) throw removeError;
  return true;
}

async function cleanupResourceReservations(
  admin: AdminClient,
  workspaceId: string,
  options: ReservationCleanupOptions = {},
) {
  const { replacement } = options;
  const deadline = Date.now() + FAILING_CLEANUP_TIME_LIMIT_MS;
  let pending = false;
  let firstFailure: { error: unknown } | null = null;
  let afterId: string | null = null;
  while (true) {
    let query = admin
      .from("workspace_resource_operations")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("id")
      .limit(100);
    if (replacement) query = query.eq("kind", "sandbox").eq("provider", replacement.provider);
    if (afterId) query = query.gt("id", afterId);
    const { data, error } = await query;
    if (error) throw error;
    if (!data?.length) break;
    for (const operation of data) {
      if (firstFailure && Date.now() >= deadline) throw firstFailure.error;
      try {
        if (!(await cleanupResourceReservation(admin, workspaceId, operation, options)))
          pending = true;
      } catch (error) {
        // Replacement credentials that fail once are refused as a whole.
        if (replacement) throw error;
        // One resource its provider cannot release must not keep the others.
        console.error("[workspace-delete] resource reservation will retry", {
          error: redactedLogError(error),
          operationId: operation.id,
          workspaceId,
        });
        firstFailure ??= { error };
      }
    }
    afterId = data[data.length - 1]!.id;
    if (data.length < 100) break;
  }
  if (firstFailure) throw firstFailure.error;
  return !pending;
}

/**
 * Retire the failed acquisitions of a connection whose stored credentials are
 * about to be replaced. They keep the credentials from changing, so a revoked
 * key would otherwise block its own replacement. `connection` holds the
 * replacement credentials with the stored revision. An acquisition that is
 * neither settled nor past recovery may still be running and is left alone.
 */
export async function cleanupReplacedSandboxAcquisitions(
  admin: AdminClient,
  workspaceId: string,
  connection: SandboxConnection,
) {
  await cleanupResourceReservations(admin, workspaceId, {
    recoverOnly: true,
    replacement: connection,
  });
}

/** Retry-safe: the fence and all cleanup owners survive any thrown error. */
export async function resumeWorkspaceDeletion(admin: AdminClient, workspaceId: string) {
  const { data: workspace, error } = await admin
    .from("workspaces")
    .select("deletion_requested_at")
    .eq("id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  if (!workspace) return true;
  if (!workspace.deletion_requested_at) return false;

  await stopWorkspaceProviderSandboxes(admin, workspaceId);
  if (!(await cleanupResourceReservations(admin, workspaceId))) return false;
  await removeWorkspaceStoragePrefix(admin, "workspace-avatars", workspaceId);
  await removeWorkspaceStoragePrefix(admin, "session-attachments", workspaceId);
  await removeWorkspaceStoragePrefix(admin, "bot-message-images", workspaceId);
  await removeWorkspaceStoragePrefix(admin, "session-source-checkpoints", workspaceId);
  await removeWorkspaceStoragePrefix(admin, "session-validation-evidence", workspaceId);
  await removeWorkspaceStoragePrefix(admin, "workspace-run-exports", workspaceId);
  await removeWorkspaceStoragePrefix(admin, "factory-workflow-usage-recovery", workspaceId);
  await removeWorkspaceStoragePrefix(admin, "factory-workflow-join-conflicts", workspaceId);
  const { data: deleted, error: finishError } = await admin.rpc("finish_workspace_deletion", {
    p_workspace_id: workspaceId,
  });
  if (finishError) throw finishError;
  return deleted;
}

export async function resumePendingWorkspaceDeletions(admin: AdminClient) {
  // Failed acquisitions also retain cleanup ownership in active workspaces.
  // Reconcile those first so their credentials can eventually be rotated.
  let afterOperationId: string | null = null;
  const recoveredWorkspaces = new Set<string>();
  while (true) {
    let query = admin
      .from("workspace_resource_operations")
      .select("id, workspace_id")
      .or(`settled_at.not.is.null,recovery_after.lte.${new Date().toISOString()}`)
      .order("id")
      .limit(100);
    if (afterOperationId) query = query.gt("id", afterOperationId);
    const { data: abandoned, error: abandonedError } = await query;
    if (abandonedError) throw abandonedError;
    if (!abandoned?.length) break;
    for (const operation of abandoned) {
      if (recoveredWorkspaces.has(operation.workspace_id)) continue;
      recoveredWorkspaces.add(operation.workspace_id);
      try {
        await cleanupResourceReservations(admin, operation.workspace_id, { recoverOnly: true });
      } catch (error) {
        console.error("[workspace-delete] resource recovery will retry", {
          error: redactedLogError(error),
          workspaceId: operation.workspace_id,
        });
      }
    }
    afterOperationId = abandoned[abandoned.length - 1]!.id;
    if (abandoned.length < 100) break;
  }
  let afterId: string | null = null;
  let deleted = 0;
  let pending = 0;
  while (true) {
    let query = admin
      .from("workspaces")
      .select("id")
      .not("deletion_requested_at", "is", null)
      .order("id")
      .limit(100);
    if (afterId) query = query.gt("id", afterId);
    const { data, error } = await query;
    if (error) throw error;
    if (!data?.length) break;
    for (const workspace of data) {
      try {
        if (await resumeWorkspaceDeletion(admin, workspace.id)) deleted++;
        else pending++;
      } catch (error) {
        pending++;
        console.error("[workspace-delete] cleanup will retry", {
          error: redactedLogError(error),
          workspaceId: workspace.id,
        });
      }
    }
    afterId = data[data.length - 1]!.id;
    if (data.length < 100) break;
  }
  return { deleted, pending };
}
