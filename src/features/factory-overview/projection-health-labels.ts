import { formatUtcDateTime } from "@/components/insights/format";
import type { StatusValue } from "@/components/ui/status";
import type { ProjectionHealth } from "@/features/factory-overview/projection-health-contracts";

export const projectionStatuses = {
  ready: { label: "Current", value: "healthy" },
  building: { label: "Updating", value: "in_progress" },
  paused: { label: "Paused", value: "blocked" },
  failed: { label: "Failed", value: "failed" },
  unavailable: { label: "No snapshot", value: "not_started" },
} satisfies Record<ProjectionHealth["status"], { label: string; value: StatusValue }>;

const projectionRebuildLabels = {
  idle: "No rebuild requested",
  queued: "Queued",
  building: "Rebuilding",
  completed: "Completed",
} satisfies Record<ProjectionHealth["rebuild"]["state"], string>;

/**
 * The rebuild as a fact: "Last rebuild" "8 Dec, 17:14 UTC" once one has
 * finished, or "Rebuild" "Queued, requested …" while one is pending. `text`
 * is the same fact as one line. Null when no rebuild was ever requested.
 */
export function projectionRebuildFact(rebuild: ProjectionHealth["rebuild"]) {
  if (rebuild.state === "idle") return null;
  if (rebuild.state === "completed") {
    const value = rebuild.completedAt
      ? formatUtcDateTime(rebuild.completedAt)
      : projectionRebuildLabels.completed;
    return {
      label: "Last rebuild",
      value,
      text: rebuild.completedAt ? `Last rebuild ${value}` : `Last rebuild: ${value}`,
    };
  }
  const value = `${projectionRebuildLabels[rebuild.state]}${
    rebuild.requestedAt ? `, requested ${formatUtcDateTime(rebuild.requestedAt)}` : ""
  }`;
  return { label: "Rebuild", value, text: `Rebuild: ${value}` };
}
