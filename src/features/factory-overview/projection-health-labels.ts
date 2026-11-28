import type { StatusValue } from "@/components/ui/status";
import type { ProjectionHealth } from "@/features/factory-overview/projection-health-contracts";

export const projectionStatuses = {
  ready: { label: "Current", value: "healthy" },
  building: { label: "Updating", value: "in_progress" },
  paused: { label: "Paused", value: "blocked" },
  failed: { label: "Failed", value: "failed" },
  unavailable: { label: "No snapshot", value: "not_started" },
} satisfies Record<ProjectionHealth["status"], { label: string; value: StatusValue }>;

export const projectionRebuildLabels = {
  idle: "No rebuild requested",
  queued: "Queued",
  building: "Rebuilding",
  completed: "Completed",
} satisfies Record<ProjectionHealth["rebuild"]["state"], string>;
