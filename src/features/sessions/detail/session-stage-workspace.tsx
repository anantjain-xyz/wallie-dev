"use client";

import { type ReactNode, useState } from "react";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { cn } from "@/lib/utils";
import { SessionRunFocusProvider } from "./session-activity-presentation";
import styles from "./session-review-layout.module.css";

export type SessionStageFocus = "run" | "artifact" | "empty";

/** Keep the live activity subtree mounted across presentation changes and disclosure. */
export function SessionStageWorkspace({
  activity,
  artifact,
  context,
  decision,
  specification = false,
  emptyText,
  evidence,
  focus,
  reviewControls,
  reviewHeader,
  stageName,
  stageSlug,
  status,
  toc,
}: {
  activity: ReactNode;
  artifact: ReactNode;
  context?: ReactNode;
  decision?: ReactNode;
  specification?: boolean;
  emptyText: string;
  evidence?: ReactNode;
  focus: SessionStageFocus;
  reviewControls?: ReactNode;
  reviewHeader?: ReactNode;
  stageName: string;
  stageSlug: string;
  /** Leads the stage when its run, not an artifact, is the focus. */
  status?: ReactNode;
  /** Table of contents for the rendered artifact; shown in the desktop right rail. */
  toc?: ReactNode;
}) {
  const showingArtifact = focus === "artifact";
  const artifactHeading = specification ? "Specification" : `${stageName} artifact`;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {focus === "run" ? status : null}
      <section
        aria-label={showingArtifact ? artifactHeading : undefined}
        className={showingArtifact ? cn("ui-sheet min-w-0", styles.workbench) : "contents"}
      >
        <div className={showingArtifact ? "min-w-0" : "contents"}>
          {showingArtifact ? (
            <div
              className={cn(
                "border-b border-border px-3 py-3 sm:px-5 sm:py-4",
                styles.reviewHeader,
              )}
            >
              {reviewHeader ?? (
                <h2 className="text-base font-semibold text-foreground">{artifactHeading}</h2>
              )}
            </div>
          ) : (
            reviewHeader
          )}
          {reviewControls}
          {showingArtifact ? <div className="min-w-0 p-3 sm:p-5">{artifact}</div> : null}
          {focus === "empty" ? (
            <section className="py-3" aria-label={`${stageName} stage`}>
              <h2 className="text-base font-semibold">{stageName}</h2>
              <p className="mt-1 text-sm text-muted">{emptyText}</p>
            </section>
          ) : null}
        </div>
        {/* One persistent wrapper so switching focus never changes the parent
            element type of the decision/right rail (keeps it mounted). */}
        <div className={showingArtifact ? styles.rail : "contents"}>
          {decision}
          {showingArtifact ? toc : null}
        </div>
        {focus !== "run" && evidence ? (
          <div
            className={
              showingArtifact ? cn("min-w-0 px-3 pb-5 sm:px-5", styles.delivery) : "min-w-0"
            }
          >
            {evidence}
          </div>
        ) : null}
      </section>
      <section
        aria-label="Session runs"
        className="min-w-0"
        id="session-run-activity"
        tabIndex={-1}
      >
        {focus !== "run" ? (
          <h2 id="session-runs-heading" className="text-base font-semibold text-foreground">
            Run history
          </h2>
        ) : null}
        <div className={focus === "run" ? "min-w-0" : "mt-3 min-w-0"}>
          <SessionRunFocusProvider value={focus === "run"}>{activity}</SessionRunFocusProvider>
        </div>
      </section>
      {focus === "run" && artifact ? (
        <PreviousArtifact key={stageSlug} specification={specification}>
          {artifact}
        </PreviousArtifact>
      ) : null}
      {context}
    </div>
  );
}

function PreviousArtifact({
  children,
  specification,
}: {
  children: ReactNode;
  specification: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="group/previous min-w-0 border-t border-border pt-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-2 rounded-content text-xs text-muted hover:text-foreground focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <ChevronDownIcon className="size-3.5 -rotate-90 group-open/previous:rotate-0" />
        {specification ? "Previous specification" : "Previous artifact"}
        <span className="type-label font-normal">Earlier output · not ready for review</span>
      </summary>
      {open ? <div className="mt-3 min-w-0">{children}</div> : null}
    </details>
  );
}
