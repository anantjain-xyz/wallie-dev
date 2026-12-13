import type { RepositoryOnboardingStatus } from "@/lib/repo-onboarding/contracts";

/**
 * The Repository step as three checklist items: choose a repository, install the Wallie
 * skills, save the setup commands. Pure, so the order and the one primary action are testable
 * without rendering the step.
 */

/** `waiting`: nothing to do here until someone merges the setup pull request in GitHub. */
export type RepositoryChecklistItemState = "attention" | "done" | "locked" | "todo" | "waiting";

/**
 * A setup pull request waiting for a merge never holds the primary action: the footer's
 * Continue does once the other items are done, since Verify is where the merge is required.
 */
export type RepositoryChecklistPrimary = "commands" | "repository" | "skills" | null;

export type RepositoryChecklistModel = {
  commands: RepositoryChecklistItemState;
  /** The checklist's next action; every other action renders as secondary. */
  primary: RepositoryChecklistPrimary;
  repository: RepositoryChecklistItemState;
  skills: RepositoryChecklistItemState;
};

export type RepositoryChecklistInput = {
  /** The selected repository's skill setup; null when none is selected. */
  skillsStatus: RepositoryOnboardingStatus | "placeholder" | null;
  /** The selected repository's setup commands are saved and have no unsaved edits. */
  commandsSaved: boolean;
};

export function repositorySkillsItemState(
  status: RepositoryOnboardingStatus | "placeholder",
): RepositoryChecklistItemState {
  if (status === "ready") return "done";
  if (status === "pr_open") return "waiting";
  if (status === "conflict" || status === "error") return "attention";
  return "todo";
}

export function repositoryChecklistModel({
  commandsSaved,
  skillsStatus,
}: RepositoryChecklistInput): RepositoryChecklistModel {
  if (skillsStatus === null) {
    return { commands: "locked", primary: "repository", repository: "todo", skills: "locked" };
  }
  const skills = repositorySkillsItemState(skillsStatus);
  const commands = commandsSaved ? "done" : "todo";
  const primary: RepositoryChecklistPrimary =
    skills === "todo" || skills === "attention"
      ? "skills"
      : commands === "todo"
        ? "commands"
        : null;
  return { commands, primary, repository: "done", skills };
}

/** Why the footer's Continue waits, naming the first unfinished item; null when it can go. */
export function repositoryChecklistBlockedReason({
  commandsSaved,
  skillsStatus,
}: RepositoryChecklistInput): string | null {
  if (skillsStatus === null) return "Choose a repository to continue.";
  if (skillsStatus === "conflict") return "Resolve the skill file conflicts to continue.";
  if (skillsStatus === "error") return "Prepare Wallie skills again to continue.";
  if (skillsStatus !== "ready" && skillsStatus !== "pr_open") {
    return "Prepare Wallie skills to continue.";
  }
  if (!commandsSaved) return "Save the setup commands to continue.";
  return null;
}
