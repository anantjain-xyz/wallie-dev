import type { SessionPhaseStatus } from "@/features/sessions/types";
import type { Enums } from "@/lib/supabase/database.types";

export type SessionDisplayStatus = SessionPhaseStatus | "failed" | "canceled";
export const stoppedRunLabel = "Run stopped";
export const sessionRejectedBrowseFilterLabel = "Changes requested or stopped";

/** Match the latest run's failure state across session surfaces. */
export function sessionDisplayStatus({
  latestRunStatus,
  phaseStatus,
}: {
  latestRunStatus?: Enums<"agent_run_status"> | null;
  phaseStatus: SessionPhaseStatus;
}): SessionDisplayStatus {
  if (latestRunStatus === "error") return "failed";
  if (phaseStatus === "rejected" && latestRunStatus === "canceled") return "canceled";
  return phaseStatus;
}
