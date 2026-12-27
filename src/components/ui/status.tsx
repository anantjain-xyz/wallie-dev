import type { CSSProperties, HTMLAttributes } from "react";

import type { PipelinePhaseStatus } from "@/lib/pipeline/types";
import type { Enums } from "@/lib/supabase/database.types";
import { cn } from "@/lib/utils";

export const STATUS_VALUES = [
  "awaiting_review",
  "in_progress",
  "running",
  "approved",
  "complete",
  "rejected",
  "failed",
  "queued",
  "upcoming",
  "canceled",
  "archived",
  "skipped",
  "healthy",
  "needs_attention",
  "blocked",
  "not_started",
] as const;

export type StatusValue = (typeof STATUS_VALUES)[number];
export type StatusTone =
  | "attention"
  | "progress"
  | "success"
  | "warning"
  | "danger"
  | "neutral"
  | "subdued";

export type StatusDefinition = {
  description: string;
  label: string;
  tone: StatusTone;
};

export const STATUS_DEFINITIONS = {
  awaiting_review: {
    description: "Needs review before the session can continue.",
    label: "Awaiting review",
    tone: "attention",
  },
  in_progress: {
    description: "Work is queued or in progress.",
    label: "In progress",
    tone: "progress",
  },
  running: {
    description: "Work is in progress.",
    label: "Running",
    tone: "progress",
  },
  approved: {
    description: "The stage artifact was approved.",
    label: "Approved",
    tone: "success",
  },
  complete: {
    description: "Work completed successfully.",
    label: "Complete",
    tone: "success",
  },
  rejected: {
    description: "Changes were requested before this work can continue.",
    label: "Changes requested",
    tone: "warning",
  },
  failed: {
    description: "Work stopped because of an error.",
    label: "Failed",
    tone: "danger",
  },
  queued: {
    description: "Work is queued and has not started.",
    label: "Queued",
    tone: "neutral",
  },
  upcoming: {
    description: "This stage has not started yet.",
    label: "Upcoming",
    tone: "neutral",
  },
  canceled: {
    description: "Work was canceled.",
    label: "Canceled",
    tone: "subdued",
  },
  archived: {
    description: "This item is archived.",
    label: "Archived",
    tone: "subdued",
  },
  skipped: {
    description: "This step was skipped.",
    label: "Skipped",
    tone: "subdued",
  },
  healthy: {
    description: "Configuration is healthy.",
    label: "Healthy",
    tone: "success",
  },
  needs_attention: {
    description: "Configuration needs attention.",
    label: "Needs attention",
    tone: "warning",
  },
  blocked: {
    description: "Configuration is blocked.",
    label: "Blocked",
    tone: "danger",
  },
  not_started: {
    description: "Configuration has not started.",
    label: "Not started",
    tone: "neutral",
  },
} satisfies Record<StatusValue, StatusDefinition>;

const UNKNOWN_STATUS_DEFINITION: StatusDefinition = {
  description: "Wallie couldn’t identify this status.",
  label: "Status unavailable",
  tone: "neutral",
};

export const SESSION_PHASE_STATUS_VALUES = {
  in_progress: "in_progress",
  awaiting_review: "awaiting_review",
  approved: "approved",
  rejected: "rejected",
} satisfies Record<PipelinePhaseStatus, StatusValue>;

type AgentRunStatus = Enums<"agent_run_status">;

export const AGENT_RUN_STATUS_VALUES = {
  canceled: "canceled",
  error: "failed",
  queued: "queued",
  running: "running",
  started: "running",
  success: "complete",
} satisfies Record<AgentRunStatus, StatusValue>;

export function sessionPhaseStatusValue(status: PipelinePhaseStatus): StatusValue {
  return SESSION_PHASE_STATUS_VALUES[status];
}

export function agentRunStatusValue(status: AgentRunStatus): StatusValue {
  return AGENT_RUN_STATUS_VALUES[status];
}

export function resolveStatusDefinition(value: unknown): StatusDefinition {
  if (typeof value === "string" && Object.hasOwn(STATUS_DEFINITIONS, value)) {
    return STATUS_DEFINITIONS[value as StatusValue];
  }

  if (process.env.NODE_ENV === "development") {
    console.warn("Unknown product status", { value });
  }

  return UNKNOWN_STATUS_DEFINITION;
}

const toneClasses: Record<StatusTone, string> = {
  attention: "border-accent bg-accent-soft text-accent font-semibold",
  danger: "border-danger/30 bg-danger-soft text-danger",
  neutral: "border-border bg-control-muted text-muted",
  progress: "border-accent/30 bg-accent-soft text-accent",
  subdued: "border-border bg-control-muted text-muted",
  success: "border-success/30 bg-success-soft text-success",
  warning: "border-warning/30 bg-warning-soft text-warning",
};

export type StatusProps = Omit<HTMLAttributes<HTMLSpanElement>, "children"> & {
  /** Keeps the full label visible while reducing padding for dense layouts. */
  compact?: boolean;
  /** Overrides the grammar description when the surrounding context can be more specific. */
  description?: string;
  /** Overrides display copy without changing the status's semantic tone or icon. */
  label?: string;
  /** Compile-time status grammar. Invalid runtime values still fail safely. */
  value: StatusValue;
  /** Draw running and needs-review states as a tiny still Wallie, for session rows. */
  wallie?: boolean;
};

export function Status({
  className,
  compact = false,
  description,
  label,
  value,
  wallie = false,
  ...props
}: StatusProps) {
  const definition = resolveStatusDefinition(value);
  const visibleLabel = label ?? definition.label;
  const accessibleLabel =
    description !== undefined
      ? `${visibleLabel}. ${description}`
      : label === undefined
        ? `${visibleLabel}. ${definition.description}`
        : visibleLabel;

  return (
    <span
      aria-label={accessibleLabel}
      className={cn(
        "ui-status inline-flex max-w-full items-center gap-1.5 rounded-full border text-xs leading-5",
        compact ? "px-2 py-0.5" : "px-2.5 py-1",
        toneClasses[definition.tone],
        className,
      )}
      data-status={typeof value === "string" ? value : "unknown"}
      data-tone={definition.tone}
      {...props}
    >
      {wallie && (definition.tone === "progress" || definition.tone === "attention") ? (
        <WallieGlyph working={definition.tone === "progress"} />
      ) : (
        <StatusGlyph icon={definition.tone} />
      )}
      <span className="min-w-0 whitespace-nowrap">{visibleLabel}</span>
    </span>
  );
}

/**
 * Wallie's head at status-icon size: eyes that scan while working, or an orange antenna light
 * when a session needs you. A few hundred bytes, because it repeats on every row.
 */
function WallieGlyph({ working }: { working: boolean }) {
  return (
    <svg aria-hidden="true" className="ui-status-icon h-3.5 w-3.5 shrink-0" viewBox="0 0 16 16">
      <path d="M8 4.2V2.4" stroke="currentColor" strokeLinecap="round" />
      <circle cx="8" cy="2" r="1.3" fill={working ? "currentColor" : "#f97316"} />
      <rect x="1.4" y="4.6" width="13.2" height="9.4" rx="3.4" fill="currentColor" />
      <rect x="3" y="6.2" width="10" height="6.2" rx="2.4" fill="#12141d" />
      <g className={working ? "ui-wallie-glyph-scan" : undefined} fill="#e9ecff">
        <rect x="5" y="7.6" width="1.9" height="2.6" rx=".9" />
        <rect x="9.1" y="7.6" width="1.9" height="2.6" rx=".9" />
      </g>
    </svg>
  );
}

function StatusGlyph({ icon }: { icon: StatusTone }) {
  const className = cn(
    "ui-status-icon h-3.5 w-3.5 shrink-0",
    icon === "progress" && "animate-spin motion-reduce:animate-none",
  );

  switch (icon) {
    case "attention":
      return (
        <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 16 16">
          <path d="M8 2.25 13.75 8 8 13.75 2.25 8 8 2.25Z" stroke="currentColor" />
          <path d="M8 5.25v3.5M8 11h.01" stroke="currentColor" strokeLinecap="round" />
        </svg>
      );
    case "progress":
      return (
        <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 16 16">
          <path d="M13 8a5 5 0 1 1-5-5" stroke="currentColor" strokeLinecap="round" />
        </svg>
      );
    case "success":
      return (
        <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r="5.25" stroke="currentColor" />
          <path d="m5.5 8 1.6 1.6 3.4-3.4" stroke="currentColor" strokeLinecap="round" />
        </svg>
      );
    case "warning":
      return (
        <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 16 16">
          <path d="M8 2.4 14 13H2L8 2.4Z" stroke="currentColor" strokeLinejoin="round" />
          <path d="M8 6v3.2M8 11.4h.01" stroke="currentColor" strokeLinecap="round" />
        </svg>
      );
    case "danger":
      return (
        <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r="5.25" stroke="currentColor" />
          <path d="m6.25 6.25 3.5 3.5m0-3.5-3.5 3.5" stroke="currentColor" strokeLinecap="round" />
        </svg>
      );
    case "subdued":
      return (
        <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r="5.25" stroke="currentColor" />
          <path d="M5.5 8h5" stroke="currentColor" strokeLinecap="round" />
        </svg>
      );
    case "neutral":
      return (
        <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r="5.25" stroke="currentColor" />
          <path d="M8 5v3.25l2 1.25" stroke="currentColor" strokeLinecap="round" />
        </svg>
      );
  }
}
