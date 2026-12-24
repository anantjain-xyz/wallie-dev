import { PlusIcon } from "@/components/shared/icons/plus-icon";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { onboardingSetupAction, type OnboardingResumeState } from "@/features/onboarding/resume";
import { workspaceOnboardingPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

type SessionsZeroStateProps = {
  /** Owners and admins resume setup; members can only view it. */
  canManageSetup?: boolean;
  className?: string;
  newSessionHref: string;
  onboarding: OnboardingResumeState | null;
  variant?: "archived" | "first-run";
  workspaceSlug: string;
};

/**
 * Zero-state for surfaces that list sessions (the board and the sessions
 * list). The archived variant avoids presenting an experienced workspace as a
 * first-time user. The primary action is the setup action ("Resume setup", or
 * "View setup" for members) while onboarding is incomplete, otherwise
 * "New session".
 */
export function SessionsZeroState({
  canManageSetup = true,
  className,
  newSessionHref,
  onboarding,
  variant = "first-run",
  workspaceSlug,
}: SessionsZeroStateProps) {
  const setupAction = onboardingSetupAction(onboarding, canManageSetup);
  const shouldResumeSetup = setupAction !== null;
  const hasArchivedSessions = variant === "archived";

  return (
    <EmptyState
      action={
        setupAction ? (
          <ButtonLink
            className="ui-button-primary min-h-9"
            href={workspaceOnboardingPath(workspaceSlug)}
          >
            {setupAction.label}
          </ButtonLink>
        ) : (
          <ButtonLink
            className="ui-button-primary inline-flex min-h-9 items-center gap-2"
            href={newSessionHref}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            New session
          </ButtonLink>
        )
      }
      className={cn("border-dashed", className)}
      description={
        hasArchivedSessions
          ? shouldResumeSetup
            ? "Everything’s neatly archived. Finish setup to start a session."
            : "Everything’s neatly archived. Nothing left to review here."
          : shouldResumeSetup
            ? "Set up this workspace to start sessions."
            : "Start from a prompt. Wallie will take it stage by stage."
      }
      illustration="sessions-idle"
      title={
        hasArchivedSessions ? "Everything’s neatly archived" : "No sessions yet—ready to build?"
      }
    />
  );
}
