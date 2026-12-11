import type { SessionPhaseStatus } from "@/features/sessions/types";
import { isWallieRunActiveStatus } from "@/features/wallie/utils";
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
  if (phaseStatus === "rejected") {
    if (latestRunStatus === "canceled") return "canceled";
    if (latestRunStatus && isWallieRunActiveStatus(latestRunStatus)) return "in_progress";
  }
  return phaseStatus;
}
