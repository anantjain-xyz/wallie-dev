import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const states = {
  linked: [
    "bg-accent-soft text-accent",
    "M5.8 8.3l2.5-2.6m-2.6-.8 1.7-1.7a2.1 2.1 0 013 3l-2 2m-.1.9-1.7 1.7a2.1 2.1 0 01-3-3l2-2",
  ],
  saved: ["bg-control-muted text-muted", "M3 2.5h8v9l-4-2.4L3 11.5z"],
  ready: ["bg-success-soft text-success", "m2.4 7.2 3 3.1 6-6.3"],
  checked: [
    "bg-success-soft text-success",
    "M7 1.75a5.25 5.25 0 100 10.5 5.25 5.25 0 000-10.5zM4.6 7l1.4 1.6 3.3-3.2",
  ],
  attention: ["bg-warning-soft text-warning", "M7 2l5.5 9.5h-11zM7 5.4v2.9m0 1.5h.01"],
  unavailable: [
    "bg-danger-soft text-danger",
    "M7 1.75a5.25 5.25 0 100 10.5 5.25 5.25 0 000-10.5zM5 5l4 4m0-4L5 9",
  ],
  checking: ["bg-accent-soft text-accent", "M10.9 3.1A5.2 5.2 0 102 8m8.9-4.9h-3m3 0v3"],
  neutral: ["bg-control-muted text-muted", "M3 7h8"],
} as const;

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
  const [tone, glyph] = states[state];
  return (
    <span
      aria-label={announce ? undefined : label}
      className={cn(
        "inline-flex w-fit max-w-full items-center gap-1.5 rounded-content px-2 py-0.5 text-xs leading-5 font-medium [overflow-wrap:anywhere]",
        tone,
      )}
      data-connection-state={state}
      role={announce ? "status" : "img"}
    >
      <svg aria-hidden="true" className="size-3.5 shrink-0" fill="none" viewBox="0 0 14 14">
        <path
          d={glyph}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.25"
        />
      </svg>
      <span>{label}</span>
    </span>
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
