"use client";

import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { EvidenceDisclosureButton } from "./evidence-disclosure-button";

/** The disclosure shared by a run's screenshots, recordings and visual proofs. */
export function EvidenceSection({
  children,
  expanded,
  listLabel,
  loadingText,
  messages,
  onRetry,
  onToggle,
  result,
  retryText,
  standalone = false,
  title,
  unavailableText,
}: {
  /** The list items, or null when there are none to show. */
  children: ReactNode;
  expanded: boolean;
  listLabel: string;
  loadingText: string;
  /** What to say about the loaded evidence, such as a missing linked item. */
  messages: (string | false)[];
  onRetry: () => void;
  onToggle: () => void;
  result: readonly unknown[] | "unavailable" | null;
  retryText: string;
  standalone?: boolean;
  title: string;
  unavailableText: string;
}) {
  const sectionId = useId();
  return (
    <section className={standalone ? "mt-2 min-w-0" : "@container min-w-0"}>
      <EvidenceDisclosureButton
        controls={sectionId}
        expanded={expanded}
        standalone={standalone}
        onClick={onToggle}
      >
        {title}
      </EvidenceDisclosureButton>
      <div
        id={sectionId}
        hidden={!expanded}
        className={standalone ? "mt-3 min-w-0" : "min-w-0 px-1.5 pt-1 pb-3"}
      >
        {expanded && result === null ? (
          <p role="status" className="text-sm text-muted">
            {loadingText}
          </p>
        ) : null}
        {expanded && result === "unavailable" ? (
          <div className="space-y-2">
            <p role="status" className="text-sm text-muted">
              {unavailableText}
            </p>
            <Button type="button" className="ui-button min-h-11" onClick={onRetry}>
              {retryText}
            </Button>
          </div>
        ) : null}
        {expanded && Array.isArray(result)
          ? messages.map((message) =>
              message ? (
                <p key={message} role="status" className="text-sm text-muted">
                  {message}
                </p>
              ) : null,
            )
          : null}
        {expanded && children ? (
          <ul aria-label={listLabel} className="ui-sheet min-w-0 divide-y divide-border px-3">
            {children}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
