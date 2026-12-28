import { NextResponse } from "next/server";

import {
  type SandboxConnectionPreviews,
  sandboxProviderSchema,
  upsertDaytonaSandboxConnectionSchema,
  upsertE2BSandboxConnectionSchema,
} from "@/lib/sandbox-connections/contracts";
import {
  acquireSandboxConnectionMutationLock,
  adoptSandboxProviderIfNoDefault,
  getEnabledSandboxProviders,
  loadWorkspaceSandboxConnection,
  loadWorkspaceSandboxOverview,
  normalizeDaytonaApiUrl,
  SandboxConnectionActiveWorkError,
  SandboxConnectionInvalidError,
  SandboxConnectionMutationInProgressError,
  saveDaytonaSandboxConnection,
  saveE2BSandboxConnection,
  stopWorkspaceOwnedSandboxes,
  validateDaytonaSandboxCredentials,
  validateE2BSandboxCredentials,
  validateVercelSandboxCredentials,
} from "@/lib/sandbox-connections/server";
import { stopVercelWorkspaceOwnedSandboxes } from "@/lib/sandbox-connections/cleanup";
import { confirmConnectionSandboxCleanup } from "@/lib/sandbox-connections/cleanup-receipts";
import {
  assertReplacementOwnsSandboxes,
  SandboxReplacementAccountError,
} from "@/lib/sandbox-connections/replacement-ownership";
import { hasOtherConnectedSandboxProvider } from "@/lib/sandbox-connections/switch-target";
import { SandboxCredentialsRefusedError } from "@/lib/sandbox/credentials-refused";
import { providerLabel } from "@/lib/sandbox/provider-contract";
import type {
  DaytonaSandboxCredentials,
  E2BSandboxCredentials,
  SandboxConnection,
} from "@/lib/sandbox/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { upsertVercelSandboxConnectionSchema } from "@/lib/vercel-sandbox/contracts";
import { saveVercelSandboxConnection } from "@/lib/vercel-sandbox/server";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";
import { cleanupReplacedSandboxAcquisitions } from "@/lib/workspaces/deletion";

const CHECKED_PROVIDERS = { daytona: "Daytona", e2b: "E2B", vercel: "Vercel" } as const;

/** Stable code for refused stored credentials; `sandbox-provider-section.tsx` allowlists it. */
const STORED_CREDENTIALS_REFUSED_ERROR =
  "The sandbox provider refused the saved credentials, so earlier sandboxes cannot be cleaned up.";

type ReplacementKey =
  | { credentials: DaytonaSandboxCredentials; provider: "daytona" }
  | { credentials: E2BSandboxCredentials; provider: "e2b" };
type RouteContext = { params: Promise<{ provider: string; workspaceId: string }> };

export async function PUT(request: Request, context: RouteContext) {
  const params = await parseContext(context);
  if (params.response) return params.response;
  const access = await requireWorkspaceAccessById(params.workspaceId, { requireManager: true });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  if (!getEnabledSandboxProviders().includes(params.provider)) {
    return NextResponse.json({ error: "Sandbox provider is disabled." }, { status: 404 });
  }
  const body = await request.json().catch(() => null);
  const admin = createSupabaseAdminClient();
  let release: (() => Promise<void>) | null = null;
  let connection: NonNullable<SandboxConnectionPreviews[keyof SandboxConnectionPreviews]>;

  try {
    release = await acquireSandboxConnectionMutationLock(
      admin,
      access.context.workspace.id,
      params.provider,
    );
    const existing = await loadExistingConnectionForCleanup(
      admin,
      access.context.workspace.id,
      params.provider,
    );

    if (params.provider === "e2b") {
      const parsed = upsertE2BSandboxConnectionSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues[0]?.message);
      const validation = await validateE2BSandboxCredentials(parsed.data);
      if (!validation.ok) {
        return validation.rejected
          ? invalid("E2B rejected the API key.")
          : unfinishedCheck("e2b", access.context.workspace.id, validation.error);
      }
      if (existing) {
        await cleanupReplacedConnection(admin, existing.connection, access.context.workspace.id, {
          credentials: parsed.data,
          provider: "e2b",
        });
      }
      connection = await saveE2BSandboxConnection({
        admin,
        apiKey: parsed.data.apiKey,
        createdByMemberId: access.context.currentMember.id,
        template: parsed.data.template,
        workspaceId: access.context.workspace.id,
      });
    } else if (params.provider === "daytona") {
      const parsed = upsertDaytonaSandboxConnectionSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues[0]?.message);
      try {
        normalizeDaytonaApiUrl(parsed.data.apiUrl);
      } catch (error) {
        return invalid(error instanceof Error ? error.message : undefined);
      }
      const validation = await validateDaytonaSandboxCredentials(parsed.data);
      if (!validation.ok) {
        return validation.rejected
          ? invalid("Daytona rejected the connection.")
          : unfinishedCheck("daytona", access.context.workspace.id, validation.error);
      }
      if (existing) {
        await cleanupReplacedConnection(admin, existing.connection, access.context.workspace.id, {
          credentials: validation.credentials,
          provider: "daytona",
        });
      }
      connection = await saveDaytonaSandboxConnection({
        admin,
        apiKey: validation.credentials.apiKey,
        apiUrl: validation.credentials.apiUrl!,
        createdByMemberId: access.context.currentMember.id,
        target: validation.credentials.target,
        workspaceId: access.context.workspace.id,
      });
    } else {
      const parsed = upsertVercelSandboxConnectionSchema.safeParse(body);
      if (!parsed.success) return invalid(parsed.error.issues[0]?.message);
      const validation = await validateVercelSandboxCredentials(parsed.data);
      // 422 only when Vercel refused well-formed credentials, so the form offers the manual ID
      // fields.
      if (!validation.ok) {
        if ("rejected" in validation && validation.rejected === true) {
          return invalid(validation.error, 422);
        }
        return unfinishedCheck("vercel", access.context.workspace.id, validation.error);
      }
      if (existing) {
        // A revoked token cannot retire its sandboxes. A validated replacement
        // for the same project can do so while retaining the old ownership revision.
        const previous = existing.connection;
        const workspaceId = access.context.workspace.id;
        if (
          previous.provider === "vercel" &&
          previous.credentials.projectId === parsed.data.projectId &&
          previous.credentials.teamId === parsed.data.teamId
        ) {
          const replacement = { ...previous, credentials: parsed.data };
          await cleanupExistingConnection(admin, replacement, workspaceId);
          await cleanupReplacedSandboxAcquisitions(admin, workspaceId, replacement);
        } else {
          await cleanupExistingConnection(admin, previous, workspaceId);
        }
      }
      connection = await saveVercelSandboxConnection({
        admin,
        credentials: parsed.data,
        createdByMemberId: access.context.currentMember.id,
        projectName: validation.projectName,
        workspaceId: access.context.workspace.id,
      });
    }
  } catch (error) {
    return connectionConflict(error);
  } finally {
    if (release) await release();
  }

  // Outside the provider mutation lock: set_active_sandbox_provider refuses while any
  // sandbox connection mutation for the workspace is in flight.
  const settings = await adoptSandboxProviderIfNoDefault({
    admin,
    memberId: access.context.currentMember.id,
    provider: params.provider,
    workspaceId: access.context.workspace.id,
  });
  return NextResponse.json({ connection, settings });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const params = await parseContext(context);
  if (params.response) return params.response;
  const access = await requireWorkspaceAccessById(params.workspaceId, { requireManager: true });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const admin = createSupabaseAdminClient();
  let release: (() => Promise<void>) | null = null;
  try {
    release = await acquireSandboxConnectionMutationLock(
      admin,
      access.context.workspace.id,
      params.provider,
    );
    // The lock already refused if any Wallie work is active. Without another connected provider
    // there is nothing to switch to, and the default is left without a connection, as in a new
    // workspace: runs stay blocked, and the next connection saved becomes the default.
    const settings = await loadWorkspaceSandboxOverview(admin, access.context.workspace.id);
    if (
      settings.activeProvider === params.provider &&
      hasOtherConnectedSandboxProvider(settings, params.provider)
    ) {
      return NextResponse.json(
        {
          error: `Switch to another sandbox provider before disconnecting ${providerLabel(params.provider)}.`,
        },
        { status: 409 },
      );
    }
    const existing = await loadExistingConnectionForCleanup(
      admin,
      access.context.workspace.id,
      params.provider,
    );
    if (existing)
      await cleanupExistingConnection(admin, existing.connection, access.context.workspace.id);
    const table =
      params.provider === "vercel"
        ? "workspace_vercel_sandbox_connections"
        : params.provider === "e2b"
          ? "workspace_e2b_sandbox_connections"
          : "workspace_daytona_sandbox_connections";
    const { error } = await admin
      .from(table)
      .delete()
      .eq("workspace_id", access.context.workspace.id);
    if (error) throw error;
    return NextResponse.json({ connection: null });
  } catch (error) {
    return connectionConflict(error);
  } finally {
    if (release) await release();
  }
}

async function loadExistingConnectionForCleanup(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  workspaceId: string,
  provider: "daytona" | "e2b" | "vercel",
) {
  try {
    return await loadWorkspaceSandboxConnection(admin, workspaceId, provider);
  } catch (error) {
    if (provider === "daytona" && error instanceof SandboxConnectionInvalidError) {
      console.warn("[sandbox-connection] skipping cleanup for policy-rejected Daytona endpoint", {
        error: error.message,
        workspaceId,
      });
      return null;
    }
    throw error;
  }
}

/** Answer 409 when the stored connection cannot change yet; rethrow anything else. */
function connectionConflict(error: unknown) {
  if (error instanceof SandboxCredentialsRefusedError) {
    console.warn("[sandbox-connection] provider refused the stored credentials", {
      error: error.message,
      provider: error.provider,
    });
    return NextResponse.json({ error: STORED_CREDENTIALS_REFUSED_ERROR }, { status: 409 });
  }
  if (
    error instanceof SandboxConnectionActiveWorkError ||
    error instanceof SandboxConnectionMutationInProgressError ||
    error instanceof SandboxReplacementAccountError ||
    isWorkspaceCredentialFence(error)
  ) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }
  throw error;
}

/** The database refuses credential changes while an acquisition or workspace deletion needs them. */
function isWorkspaceCredentialFence(error: unknown): error is { code: string; message: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P0010" &&
    "message" in error &&
    typeof error.message === "string"
  );
}

function invalid(message?: string, status: 400 | 422 = 400) {
  return NextResponse.json(
    { error: message || "Sandbox connection input is invalid." },
    { status },
  );
}

/**
 * A check that couldn't finish (network, provider 5xx, deadline) is 400 with a fixed code that
 * `sandbox-provider-section.tsx` maps to retry copy. Its detail can hold provider output, so only
 * the log sees it.
 */
function unfinishedCheck(
  provider: keyof typeof CHECKED_PROVIDERS,
  workspaceId: string,
  error: string | undefined,
) {
  const label = CHECKED_PROVIDERS[provider];
  console.warn(`[sandbox-connection] ${label} credential check could not finish`, {
    error,
    workspaceId,
  });
  return invalid(`${label} connection check could not finish.`);
}

async function parseContext(
  context: RouteContext,
): Promise<
  | { provider: "daytona" | "e2b" | "vercel"; response?: never; workspaceId: string }
  | { provider?: never; response: NextResponse; workspaceId?: never }
> {
  const { provider, workspaceId } = await context.params;
  const parsed = sandboxProviderSchema.safeParse(provider);
  if (!parsed.success) {
    return {
      response: NextResponse.json({ error: "Unsupported sandbox provider." }, { status: 404 }),
    };
  }
  return { provider: parsed.data, workspaceId };
}

async function cleanupExistingConnection(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  connection: SandboxConnection,
  workspaceId: string,
) {
  if (connection.provider === "vercel")
    await stopVercelWorkspaceOwnedSandboxes({
      admin,
      connection,
      workspaceId,
      requireAllOwned: true,
    });
  else await stopWorkspaceOwnedSandboxes({ admin, connection, workspaceId });
  await confirmConnectionSandboxCleanup({ admin, connection, workspaceId });
}

/**
 * Clean up with the stored key. Once the provider refuses that key, nothing it
 * owns can be retired with it, so continue with the validated replacement under
 * the stored revision, provided the replacement can speak for the same account.
 */
async function cleanupReplacedConnection(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  previous: SandboxConnection,
  workspaceId: string,
  next: ReplacementKey,
) {
  try {
    await cleanupExistingConnection(admin, previous, workspaceId);
  } catch (error) {
    if (!(error instanceof SandboxCredentialsRefusedError)) throw error;
    // Another Daytona endpoint is another installation: it cannot vouch for these sandboxes.
    if (
      previous.provider === "daytona" &&
      next.provider === "daytona" &&
      previous.credentials.apiUrl !== next.credentials.apiUrl
    ) {
      throw error;
    }
    const replacement = { ...next, revision: previous.revision };
    await assertReplacementOwnsSandboxes({ admin, connection: replacement, workspaceId });
    await cleanupExistingConnection(admin, replacement, workspaceId);
    await cleanupReplacedSandboxAcquisitions(admin, workspaceId, replacement);
  }
}
