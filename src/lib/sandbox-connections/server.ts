import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  type DaytonaSandboxConnectionPreview,
  type E2BSandboxConnectionPreview,
  type SandboxConnectionPreviews,
  type SandboxConnectionStatus,
  type SandboxSettingsResponse,
} from "./contracts";
import { buildSecretPreview, decryptSecretValue, encryptSecretValue } from "@/lib/secrets/crypto";
import {
  listRunningSandboxes,
  stopSandboxById,
  validateSandboxConnection,
  type DaytonaSandboxCredentials,
  type E2BSandboxCredentials,
  type SandboxConnection,
  type SandboxProvider,
  type VercelSandboxCredentials,
} from "@/lib/sandbox";
import {
  runBoundedSandboxProviderOperation,
  SandboxProviderDeadlineError,
} from "@/lib/sandbox/lifecycle";
import {
  getSandboxProviderContract,
  listSandboxProviders,
  providerLabel,
} from "@/lib/sandbox/provider-contract";
import type { Database, Tables } from "@/lib/supabase/database.types";
import {
  loadConnectedVercelSandboxConnections,
  loadVercelSandboxConnection,
  loadVercelSandboxConnectionPreview,
  validateVercelSandboxCredentialsUnbounded,
} from "@/lib/vercel-sandbox/server";

import { hasRetainedSandboxSource, loadSandboxProtectedJobAttempts } from "./run-cleanup-ownership";

type AdminClient = SupabaseClient<Database>;
type E2BRow = Tables<"workspace_e2b_sandbox_connections">;
type DaytonaRow = Tables<"workspace_daytona_sandbox_connections">;

const DAYTONA_CLOUD_API_URL = "https://app.daytona.io/api";
const apiKeyPreviewSelect =
  "workspace_id, api_key_preview, status, connection_revision, last_validated_at, last_validation_error, updated_at";
const e2bPreviewSelect = `${apiKeyPreviewSelect}, template`;
const e2bSecretSelect = `${e2bPreviewSelect}, encrypted_api_key`;
const daytonaPreviewSelect = `${apiKeyPreviewSelect}, api_url, target`;
const daytonaSecretSelect = `${daytonaPreviewSelect}, encrypted_api_key`;

export class SandboxConnectionMissingError extends Error {
  readonly provider: SandboxProvider;
  constructor(provider: SandboxProvider) {
    super(`Connect ${providerLabel(provider)} before starting Wallie runs.`);
    this.name = "SandboxConnectionMissingError";
    this.provider = provider;
  }
}

export class SandboxConnectionInvalidError extends Error {
  readonly provider: SandboxProvider;
  constructor(provider: SandboxProvider, message?: string | null) {
    super(message || `The saved ${providerLabel(provider)} connection is invalid. Reconnect it.`);
    this.name = "SandboxConnectionInvalidError";
    this.provider = provider;
  }
}

export class SandboxConnectionMutationInProgressError extends Error {
  constructor() {
    super("Sandbox connection update is already in progress. Try again shortly.");
    this.name = "SandboxConnectionMutationInProgressError";
  }
}

export class SandboxConnectionActiveWorkError extends Error {
  constructor() {
    super("Cannot change this sandbox connection while related Wallie work is active.");
    this.name = "SandboxConnectionActiveWorkError";
  }
}

export class SandboxSettingsStaleError extends Error {
  constructor() {
    super("Sandbox provider setting changed. Refresh and try again.");
    this.name = "SandboxSettingsStaleError";
  }
}

export { providerLabel };

export function getEnabledSandboxProviders(): SandboxProvider[] {
  const providers = listSandboxProviders();
  const environmentVariable = getSandboxProviderContract(providers[0]).enablementPolicy
    .environmentVariable;
  const raw = process.env[environmentVariable];
  if (!raw) {
    return providers.filter(
      (provider) => getSandboxProviderContract(provider).enablementPolicy.defaultEnabled,
    );
  }
  const selected = new Set(raw.split(",").map((value) => value.trim().toLowerCase()));
  return providers.filter((provider) => selected.has(provider));
}

export function normalizeDaytonaApiUrl(value?: string): string {
  const raw = value?.trim() || DAYTONA_CLOUD_API_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Daytona API URL must be a valid HTTPS URL.");
  }
  if (url.protocol !== "https:") throw new Error("Daytona API URL must use HTTPS.");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Daytona API URL cannot contain credentials, query parameters, or fragments.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  const normalized = url.toString().replace(/\/$/, "");
  const allowed = new Set<string>([DAYTONA_CLOUD_API_URL]);
  for (const entry of (process.env.WALLIE_DAYTONA_API_URL_ALLOWLIST ?? "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const candidate = new URL(trimmed);
      if (candidate.protocol === "https:" && !candidate.username && !candidate.password) {
        candidate.pathname = candidate.pathname.replace(/\/+$/, "") || "/";
        allowed.add(candidate.toString().replace(/\/$/, ""));
      }
    } catch {
      // Invalid operator entries never broaden the allowlist.
    }
  }
  if (!allowed.has(normalized)) {
    throw new Error("Daytona API URL is not allowed by this Wallie deployment.");
  }
  return normalized;
}

export async function loadWorkspaceSandboxSettings(
  admin: AdminClient,
  workspaceId: string,
): Promise<{ activeProvider: SandboxProvider; revision: number; updatedAt: string | null }> {
  const { data, error } = await admin
    .from("workspace_sandbox_settings")
    .select("active_provider, revision, updated_at")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return {
    activeProvider: normalizeProvider(data?.active_provider),
    revision: Number(data?.revision ?? 1),
    updatedAt: data?.updated_at ?? null,
  };
}

export async function loadWorkspaceSandboxOverview(
  admin: AdminClient,
  workspaceId: string,
): Promise<SandboxSettingsResponse> {
  const [settings, vercel, e2b, daytona] = await Promise.all([
    loadWorkspaceSandboxSettings(admin, workspaceId),
    loadVercelSandboxConnectionPreview(admin, workspaceId),
    loadE2BSandboxConnectionPreview(admin, workspaceId),
    loadDaytonaSandboxConnectionPreview(admin, workspaceId),
  ]);
  return {
    ...settings,
    connections: { daytona, e2b, vercel },
    enabledProviders: getEnabledSandboxProviders(),
  };
}

export async function loadE2BSandboxConnectionPreview(
  admin: AdminClient,
  workspaceId: string,
): Promise<E2BSandboxConnectionPreview | null> {
  const { data, error } = await admin
    .from("workspace_e2b_sandbox_connections")
    .select(e2bPreviewSelect)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return data ? mapE2BPreview(data as E2BRow) : null;
}

export async function loadDaytonaSandboxConnectionPreview(
  admin: AdminClient,
  workspaceId: string,
): Promise<DaytonaSandboxConnectionPreview | null> {
  const { data, error } = await admin
    .from("workspace_daytona_sandbox_connections")
    .select(daytonaPreviewSelect)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return data ? mapDaytonaPreview(data as DaytonaRow) : null;
}

export async function loadWorkspaceSandboxConnection(
  admin: AdminClient,
  workspaceId: string,
  provider: SandboxProvider,
): Promise<{
  connection: SandboxConnection;
  preview: SandboxConnectionPreviews[SandboxProvider];
} | null> {
  if (provider === "vercel") {
    const record = await loadVercelSandboxConnection(admin, workspaceId);
    if (!record) return null;
    return {
      connection: {
        credentials: record.credentials,
        provider,
        revision: record.preview.connectionRevision ?? record.preview.updatedAt,
      },
      preview: record.preview,
    };
  }

  if (provider === "e2b") {
    const { data, error } = await admin
      .from("workspace_e2b_sandbox_connections")
      .select(e2bSecretSelect)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const row = data as E2BRow;
    return {
      connection: { credentials: e2bCredentials(row), provider, revision: row.connection_revision },
      preview: mapE2BPreview(row),
    };
  }
  const { data, error } = await admin
    .from("workspace_daytona_sandbox_connections")
    .select(daytonaSecretSelect)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as DaytonaRow;
  let apiUrl: string;
  try {
    apiUrl = normalizeDaytonaApiUrl(row.api_url);
  } catch (policyError) {
    throw new SandboxConnectionInvalidError(
      "daytona",
      policyError instanceof Error ? policyError.message : "Daytona API URL is invalid.",
    );
  }
  return {
    connection: {
      credentials: {
        apiKey: decryptSecretValue(row.encrypted_api_key),
        apiUrl,
        target: row.target ?? undefined,
      },
      provider,
      revision: row.connection_revision,
    },
    preview: mapDaytonaPreview(row),
  };
}

export async function loadRequiredWorkspaceSandboxConnection(
  admin: AdminClient,
  workspaceId: string,
  requestedProvider?: SandboxProvider,
): Promise<{ connection: SandboxConnection; provider: SandboxProvider }> {
  const provider =
    requestedProvider ?? (await loadWorkspaceSandboxSettings(admin, workspaceId)).activeProvider;
  if (!getEnabledSandboxProviders().includes(provider)) {
    throw new SandboxConnectionInvalidError(
      provider,
      `${providerLabel(provider)} is disabled in this Wallie deployment.`,
    );
  }
  const record = await loadWorkspaceSandboxConnection(admin, workspaceId, provider);
  if (!record) throw new SandboxConnectionMissingError(provider);
  if (!record.preview || record.preview.status !== "connected") {
    throw new SandboxConnectionInvalidError(provider, record.preview?.lastValidationError);
  }
  return { connection: record.connection, provider };
}

/** A connected row, or why its saved credentials cannot be used. */
export type ConnectedSandboxConnection =
  | { connection: SandboxConnection; workspaceId: string }
  | { error: string; provider: SandboxProvider; workspaceId: string };

function unusableConnection(provider: SandboxProvider, workspaceId: string, error: unknown) {
  return {
    error:
      error instanceof Error ? error.message : `${providerLabel(provider)} connection is invalid.`,
    provider,
    workspaceId,
  };
}

/** Each row is read on its own, so one unusable connection never hides another workspace's. */
export async function loadAllConnectedSandboxConnections(
  admin: AdminClient,
): Promise<ConnectedSandboxConnection[]> {
  const [vercel, e2bResult, daytonaResult] = await Promise.all([
    loadConnectedVercelSandboxConnections(admin),
    admin
      .from("workspace_e2b_sandbox_connections")
      .select(e2bSecretSelect)
      .eq("status", "connected"),
    admin
      .from("workspace_daytona_sandbox_connections")
      .select(daytonaSecretSelect)
      .eq("status", "connected"),
  ]);
  if (e2bResult.error) throw e2bResult.error;
  if (daytonaResult.error) throw daytonaResult.error;
  return [
    ...vercel.map((record): ConnectedSandboxConnection => {
      const { preview } = record;
      if ("error" in record) {
        return unusableConnection("vercel", preview.workspaceId, record.error);
      }
      return {
        connection: {
          credentials: record.credentials,
          provider: "vercel",
          revision: preview.connectionRevision ?? preview.updatedAt,
        },
        workspaceId: preview.workspaceId,
      };
    }),
    ...((e2bResult.data ?? []) as E2BRow[]).map((row): ConnectedSandboxConnection => {
      try {
        return {
          connection: {
            credentials: e2bCredentials(row),
            provider: "e2b",
            revision: row.connection_revision,
          },
          workspaceId: row.workspace_id,
        };
      } catch (error) {
        return unusableConnection("e2b", row.workspace_id, error);
      }
    }),
    ...((daytonaResult.data ?? []) as DaytonaRow[]).map((row): ConnectedSandboxConnection => {
      try {
        return {
          connection: {
            credentials: {
              apiKey: decryptSecretValue(row.encrypted_api_key),
              apiUrl: normalizeDaytonaApiUrl(row.api_url),
              target: row.target ?? undefined,
            },
            provider: "daytona",
            revision: row.connection_revision,
          },
          workspaceId: row.workspace_id,
        };
      } catch (error) {
        return unusableConnection("daytona", row.workspace_id, error);
      }
    }),
  ];
}

export async function validateE2BSandboxCredentials(credentials: E2BSandboxCredentials) {
  return validateSandboxConnection({
    credentials,
    provider: "e2b",
    revision: "validation",
  });
}

export async function validateDaytonaSandboxCredentials(credentials: DaytonaSandboxCredentials) {
  const normalized = { ...credentials, apiUrl: normalizeDaytonaApiUrl(credentials.apiUrl) };
  const validation = await validateSandboxConnection({
    credentials: normalized,
    provider: "daytona",
    revision: "validation",
  });
  return { ...validation, credentials: normalized };
}

export async function validateVercelSandboxCredentials(credentials: VercelSandboxCredentials) {
  try {
    return await runBoundedSandboxProviderOperation({
      operation: "validate",
      provider: "vercel",
      run: () => validateVercelSandboxCredentialsUnbounded(credentials),
    });
  } catch (error) {
    if (error instanceof SandboxProviderDeadlineError) {
      return { error: error.message, ok: false as const };
    }
    throw error;
  }
}

export async function saveE2BSandboxConnection(input: {
  admin: AdminClient;
  apiKey: string;
  createdByMemberId: string;
  template?: string;
  workspaceId: string;
}): Promise<E2BSandboxConnectionPreview> {
  const now = new Date().toISOString();
  const { data, error } = await input.admin
    .from("workspace_e2b_sandbox_connections")
    .upsert(
      {
        api_key_preview: buildSecretPreview(input.apiKey),
        created_by_member_id: input.createdByMemberId,
        encrypted_api_key: encryptSecretValue(input.apiKey),
        last_validated_at: now,
        last_validation_error: null,
        status: "connected",
        template: input.template ?? null,
        workspace_id: input.workspaceId,
      },
      { onConflict: "workspace_id" },
    )
    .select(e2bPreviewSelect)
    .single();
  if (error) throw error;
  return mapE2BPreview(data as E2BRow);
}

export async function saveDaytonaSandboxConnection(input: {
  admin: AdminClient;
  apiKey: string;
  apiUrl: string;
  createdByMemberId: string;
  target?: string;
  workspaceId: string;
}): Promise<DaytonaSandboxConnectionPreview> {
  const now = new Date().toISOString();
  const { data, error } = await input.admin
    .from("workspace_daytona_sandbox_connections")
    .upsert(
      {
        api_key_preview: buildSecretPreview(input.apiKey),
        api_url: normalizeDaytonaApiUrl(input.apiUrl),
        created_by_member_id: input.createdByMemberId,
        encrypted_api_key: encryptSecretValue(input.apiKey),
        last_validated_at: now,
        last_validation_error: null,
        status: "connected",
        target: input.target ?? null,
        workspace_id: input.workspaceId,
      },
      { onConflict: "workspace_id" },
    )
    .select(daytonaPreviewSelect)
    .single();
  if (error) throw error;
  return mapDaytonaPreview(data as DaytonaRow);
}

export async function acquireSandboxConnectionMutationLock(
  admin: AdminClient,
  workspaceId: string,
  provider: SandboxProvider,
): Promise<() => Promise<void>> {
  const { data, error } = await admin.rpc("begin_sandbox_connection_mutation", {
    target_provider: provider,
    target_workspace_id: workspaceId,
  });
  if (error) throw error;
  if (data === "locked") throw new SandboxConnectionMutationInProgressError();
  if (data === "active") throw new SandboxConnectionActiveWorkError();
  if (typeof data !== "string" || !data) throw new Error("Failed to lock sandbox connection.");
  return async () => {
    const { error: releaseError } = await admin
      .from("workspace_sandbox_connection_mutations")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("provider", provider)
      .eq("lock_id", data);
    if (releaseError) throw releaseError;
  };
}

export async function setActiveSandboxProvider(input: {
  admin: AdminClient;
  expectedRevision: number;
  memberId: string;
  provider: SandboxProvider;
  workspaceId: string;
}): Promise<void> {
  if (!getEnabledSandboxProviders().includes(input.provider)) {
    throw new Error(`${providerLabel(input.provider)} is disabled in this deployment.`);
  }
  const { data, error } = await input.admin.rpc("set_active_sandbox_provider", {
    actor_member_id: input.memberId,
    expected_revision: input.expectedRevision,
    target_provider: input.provider,
    target_workspace_id: input.workspaceId,
  });
  if (error) throw error;
  if (data === "updated") return;
  if (data === "active") throw new SandboxConnectionActiveWorkError();
  if (data === "locked") throw new SandboxConnectionMutationInProgressError();
  if (data === "missing") throw new SandboxConnectionMissingError(input.provider);
  if (data === "invalid") throw new SandboxConnectionInvalidError(input.provider);
  if (data === "stale") throw new SandboxSettingsStaleError();
  throw new Error("Could not update the sandbox provider.");
}

/**
 * After a connection is saved, make it the workspace default when the current default has
 * no saved connection at all (a fresh workspace still points at the seeded provider). A
 * saved-but-failing default is left alone: switching away from it is the user's call.
 * Best effort: a concurrent change, active work or a lock keeps the current default.
 */
export async function adoptSandboxProviderIfNoDefault(input: {
  admin: AdminClient;
  memberId: string;
  provider: SandboxProvider;
  workspaceId: string;
}): Promise<SandboxSettingsResponse> {
  const overview = await loadWorkspaceSandboxOverview(input.admin, input.workspaceId);
  if (
    overview.activeProvider === input.provider ||
    overview.connections[overview.activeProvider] !== null ||
    overview.connections[input.provider]?.status !== "connected"
  ) {
    return overview;
  }
  try {
    await setActiveSandboxProvider({
      admin: input.admin,
      expectedRevision: overview.revision,
      memberId: input.memberId,
      provider: input.provider,
      workspaceId: input.workspaceId,
    });
  } catch (error) {
    if (
      error instanceof SandboxSettingsStaleError ||
      error instanceof SandboxConnectionActiveWorkError ||
      error instanceof SandboxConnectionMutationInProgressError ||
      error instanceof SandboxConnectionMissingError ||
      error instanceof SandboxConnectionInvalidError
    ) {
      console.warn("[sandbox-connection] kept the workspace default after saving a connection", {
        error: error.message,
        provider: input.provider,
        workspaceId: input.workspaceId,
      });
      return loadWorkspaceSandboxOverview(input.admin, input.workspaceId);
    }
    throw error;
  }
  return loadWorkspaceSandboxOverview(input.admin, input.workspaceId);
}

export async function stopWorkspaceOwnedSandboxes(input: {
  admin: AdminClient;
  connection: SandboxConnection;
  workspaceId: string;
}): Promise<void> {
  if (await hasRetainedSandboxSource(input.admin, input)) {
    throw new SandboxConnectionActiveWorkError();
  }
  const sandboxes = await listRunningSandboxes({
    connection: input.connection,
    workspaceId: input.workspaceId,
  });
  if (sandboxes.length === 0) return;
  const ids = sandboxes.map((sandbox) => sandbox.id);
  const [runs, checks] = await Promise.all([
    input.admin
      .from("agent_runs")
      .select("sandbox_id, status, agent_job_id, attempt_count")
      .eq("workspace_id", input.workspaceId)
      .eq("sandbox_provider", input.connection.provider)
      .eq("sandbox_connection_revision", input.connection.revision)
      .in("sandbox_id", ids),
    input.admin
      .from("sandbox_capability_checks")
      .select("sandbox_id")
      .eq("workspace_id", input.workspaceId)
      .eq("sandbox_provider", input.connection.provider)
      .eq("sandbox_connection_revision", input.connection.revision)
      .in("sandbox_id", ids),
  ]);
  if (runs.error) throw runs.error;
  if (checks.error) throw checks.error;
  const protectedAttempts = await loadSandboxProtectedJobAttempts(
    input.admin,
    (runs.data ?? [])
      .map((run) => run.agent_job_id)
      .filter((jobId): jobId is string => jobId !== null),
  );
  // Recovery can close a published job before its live worker finishes PR
  // delivery. Keep both its sandbox and its credentials until that work ends.
  if (
    (runs.data ?? []).some(
      (run) =>
        run.status === "queued" ||
        run.status === "started" ||
        run.status === "running" ||
        (run.status === "success" &&
          run.agent_job_id !== null &&
          run.attempt_count !== null &&
          protectedAttempts.get(run.agent_job_id) === run.attempt_count),
    )
  ) {
    throw new SandboxConnectionActiveWorkError();
  }
  const owned = new Set(
    [...(runs.data ?? []), ...(checks.data ?? [])]
      .map((row) => row.sandbox_id)
      .filter((id): id is string => Boolean(id)),
  );
  for (const sandbox of sandboxes) {
    if (!owned.has(sandbox.id)) continue;
    await stopSandboxById(sandbox.id, {
      connection: input.connection,
      throwOnError: true,
    });
  }
}

function e2bCredentials(row: E2BRow): E2BSandboxCredentials {
  return {
    apiKey: decryptSecretValue(row.encrypted_api_key),
    template: row.template ?? undefined,
  };
}

function mapApiKeyPreview(row: E2BRow | DaytonaRow) {
  return {
    apiKeyPreview: row.api_key_preview,
    connectionRevision: row.connection_revision,
    lastValidatedAt: row.last_validated_at,
    lastValidationError: row.last_validation_error,
    status: normalizeStatus(row.status),
    updatedAt: row.updated_at,
    workspaceId: row.workspace_id,
  };
}

function mapE2BPreview(row: E2BRow): E2BSandboxConnectionPreview {
  return { ...mapApiKeyPreview(row), template: row.template };
}

function mapDaytonaPreview(row: DaytonaRow): DaytonaSandboxConnectionPreview {
  let policyError: string | null = null;
  try {
    normalizeDaytonaApiUrl(row.api_url);
  } catch (error) {
    policyError = error instanceof Error ? error.message : "Daytona API URL is invalid.";
  }
  return {
    ...mapApiKeyPreview(row),
    apiUrl: row.api_url,
    ...(policyError ? { lastValidationError: policyError, status: "error" as const } : {}),
    target: row.target,
  };
}

function normalizeStatus(value: string): SandboxConnectionStatus {
  return value === "connected" ? "connected" : "error";
}

function normalizeProvider(value: string | null | undefined): SandboxProvider {
  return value === "e2b" || value === "daytona" ? value : "vercel";
}
