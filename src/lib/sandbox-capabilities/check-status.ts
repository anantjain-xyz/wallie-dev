import type { Tables } from "@/lib/supabase/database.types";

import { STALE_SANDBOX_CAPABILITY_CHECK_MS } from "./constants";
import type { SandboxCapabilityCheckState } from "./contracts";

const INTERRUPTED_CHECK_ERROR =
  "The sandbox check was interrupted before it finished. Run it again.";

/**
 * Read a check row's outcome. Only the process that runs a check completes it,
 * so a `running` row outlives a killed process; past the stale window it counts
 * as failed. The row itself is unchanged, so a late completion still applies.
 */
export function readSandboxCapabilityCheckOutcome(row: {
  checked_at?: unknown;
  error_text?: unknown;
  status?: unknown;
}): { errorText: string | null; status: "error" | "running" | "success" } {
  const errorText = typeof row.error_text === "string" ? row.error_text : null;
  if (row.status === "success") return { errorText, status: "success" };
  if (row.status !== "running") return { errorText, status: "error" };
  const startedAt = typeof row.checked_at === "string" ? Date.parse(row.checked_at) : NaN;
  return Date.now() - startedAt > STALE_SANDBOX_CAPABILITY_CHECK_MS
    ? { errorText: errorText ?? INTERRUPTED_CHECK_ERROR, status: "error" }
    : { errorText, status: "running" };
}

/** The columns of `SandboxCapabilityCheckRow`. */
export const sandboxCapabilityCheckColumns =
  "id, github_repository_id, status, capabilities, error_text, checked_at, agent_provider, agent_model, sandbox_provider, sandbox_connection_revision, sandbox_vercel_team_id, sandbox_vercel_project_id";

export type SandboxCapabilityCheckRow = Pick<
  Tables<"sandbox_capability_checks">,
  | "agent_model"
  | "agent_provider"
  | "capabilities"
  | "checked_at"
  | "error_text"
  | "github_repository_id"
  | "id"
  | "sandbox_connection_revision"
  | "sandbox_provider"
  | "sandbox_vercel_project_id"
  | "sandbox_vercel_team_id"
  | "status"
>;

export function mapSandboxCapabilityCheckRow(
  row: SandboxCapabilityCheckRow,
): SandboxCapabilityCheckState {
  return {
    agentModel: row.agent_model,
    agentProvider: row.agent_provider,
    capabilities:
      typeof row.capabilities === "object" && row.capabilities !== null
        ? (row.capabilities as SandboxCapabilityCheckState["capabilities"])
        : {},
    checkedAt: row.checked_at,
    ...readSandboxCapabilityCheckOutcome(row),
    githubRepositoryId: row.github_repository_id,
    id: row.id,
    sandboxConnectionRevision: row.sandbox_connection_revision,
    sandboxProvider:
      row.sandbox_provider === "vercel" ||
      row.sandbox_provider === "e2b" ||
      row.sandbox_provider === "daytona" ||
      row.sandbox_provider === "fake"
        ? row.sandbox_provider
        : null,
    sandboxVercelProjectId: row.sandbox_vercel_project_id,
    sandboxVercelTeamId: row.sandbox_vercel_team_id,
  };
}
