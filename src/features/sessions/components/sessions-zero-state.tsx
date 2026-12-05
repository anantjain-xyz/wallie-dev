import Link from "next/link";

import { PlusIcon } from "@/components/shared/icons/plus-icon";
import { EmptyState } from "@/components/ui/page-sections";
import {
  shouldShowOnboardingResumeCta,
  type OnboardingResumeState,
} from "@/features/onboarding/resume";
import { workspaceOnboardingPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

type SessionsZeroStateProps = {
  className?: string;
  newSessionHref: string;
  onboarding: OnboardingResumeState | null;
  variant?: "archived" | "first-run";
  workspaceSlug: string;
};

/**
 * Zero-state for surfaces that list sessions (the board and the sessions
 * list). The archived variant avoids presenting an experienced workspace as a
 * first-time user. The next action is "Resume setup" while onboarding is
 * incomplete, otherwise "New session".
 */
export function SessionsZeroState({
  className,
  newSessionHref,
  onboarding,
  variant = "first-run",
  workspaceSlug,
}: SessionsZeroStateProps) {
  const shouldResumeSetup = shouldShowOnboardingResumeCta(onboarding);
  const hasArchivedSessions = variant === "archived";

  return (
    <EmptyState
      action={
        shouldResumeSetup ? (
          <Link className="ui-button-primary min-h-9" href={workspaceOnboardingPath(workspaceSlug)}>
            Resume setup
          </Link>
        ) : (
          <Link
            className="ui-button-primary inline-flex min-h-9 items-center gap-2"
            href={newSessionHref}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            New session
          </Link>
        )
      }
      className={cn("border-dashed", className)}
      description={
        hasArchivedSessions
          ? shouldResumeSetup
            ? "All sessions are archived. Finish setup to start a session."
            : "All sessions are archived."
          : shouldResumeSetup
            ? "Set up this workspace to start sessions."
            : "Start from a prompt. Wallie will take it stage by stage."
      }
      illustration="sessions-idle"
      title={hasArchivedSessions ? "No unarchived sessions" : "No sessions yet"}
    />
  );
}
