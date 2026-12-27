import type { Enums } from "@/lib/supabase/database.types";

type PhaseStatus = Enums<"pipeline_phase_status">;

export type SessionDisplayStatus = PhaseStatus | "failed" | "canceled";

/**
 * The state every session surface and the bot's read tools show. A failed or
 * stopped run also leaves the phase at `rejected`, so the latest run tells
 * those apart from a reviewer's rejection.
 */
export function sessionDisplayStatus({
  latestRunStatus,
  phaseStatus,
}: {
  latestRunStatus?: Enums<"agent_run_status"> | null;
  phaseStatus: PhaseStatus;
}): SessionDisplayStatus {
  if (latestRunStatus === "error") return "failed";
  if (phaseStatus !== "rejected") return phaseStatus;
  switch (latestRunStatus) {
    case "canceled":
      return "canceled";
    case "queued":
    case "started":
    case "running":
      return "in_progress";
    default:
      return phaseStatus;
  }
}
