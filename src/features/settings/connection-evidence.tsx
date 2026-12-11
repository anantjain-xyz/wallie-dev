import type { ReactNode } from "react";

import { Status, type StatusValue } from "@/components/ui/status";

/** Connection evidence on the shared Status grammar: tone and icon come from the status value. */
const states = {
  linked: "healthy",
  saved: "not_started",
  ready: "healthy",
  checked: "complete",
  attention: "needs_attention",
  unavailable: "blocked",
  checking: "running",
  neutral: "not_started",
} as const satisfies Record<string, StatusValue>;

export type ConnectionState = keyof typeof states;

export function ConnectionEvidence({
  label,
  state,
  announce,
}: {
  label: string;
  state: ConnectionState;
  announce?: boolean;
}) {
  return (
    <Status
      aria-label={announce ? undefined : label}
      className="w-fit [overflow-wrap:anywhere] [&>span]:whitespace-normal"
      compact
      data-connection-state={state}
      label={label}
      role={announce ? "status" : "img"}
      value={states[state]}
    />
  );
}

export function CredentialSummary({
  actions,
  description,
  label,
  meta,
  state,
  title,
}: {
  actions?: ReactNode;
  description?: ReactNode;
  label: string;
  meta?: ReactNode;
  state: ConnectionState;
  title: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <p className="min-w-0 text-base leading-6 font-semibold text-foreground">{title}</p>
          <ConnectionEvidence label={label} state={state} />
          {meta ? <span className="type-secondary text-muted">{meta}</span> : null}
        </div>
        {description ? (
          <p className="type-secondary max-w-[64ch] text-muted">{description}</p>
        ) : null}
      </div>
      {actions}
    </div>
  );
}

export function ConnectionReceipt({ children }: { children: ReactNode }) {
  return (
    <span className="my-2.5 block space-y-1 rounded-content border border-border bg-control-hover px-3 py-2.5 [overflow-wrap:anywhere]">
      {children}
    </span>
  );
}

export const connectionViewLink =
  "inline-flex min-h-11 items-center border-b-2 border-transparent px-1 text-sm font-medium text-muted hover:text-foreground focus-visible:rounded-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-[current=page]:border-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground";

export const quietConnectionAction =
  "ui-button min-h-10 border-transparent bg-transparent px-2 text-muted underline underline-offset-4 hover:text-foreground";
