import { describe, expect, it } from "vitest";

import { buildRepositoryOnboardingPlan } from "@/lib/repo-onboarding/planner";
import {
  DEFAULT_WALLIE_SKILLS,
  RETIRED_WALLIE_SKILL_FILES,
  WALLIE_AGENTS_INSTRUCTIONS,
  WALLIE_AGENTS_INSTRUCTIONS_PATH,
} from "@/lib/repo-onboarding/skills";

describe("repository onboarding planner", () => {
  it("creates every default skill and AGENTS.md when files are missing", () => {
    const plan = buildRepositoryOnboardingPlan({
      existingFiles: [],
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.filesToCreate.map((file) => file.path).sort()).toEqual(
      [...DEFAULT_WALLIE_SKILLS.map((skill) => skill.path), WALLIE_AGENTS_INSTRUCTIONS_PATH].sort(),
    );
    expect(plan.filesToDelete).toEqual([]);
  });

  it("does not overwrite existing skill files with different content", () => {
    const skill = DEFAULT_WALLIE_SKILLS[0]!;
    const plan = buildRepositoryOnboardingPlan({
      existingFiles: [{ content: "user edited", exists: true, path: skill.path }],
      skills: [skill],
    });

    expect(plan.filesToCreate.map((file) => file.path)).toEqual([WALLIE_AGENTS_INSTRUCTIONS_PATH]);
    expect(plan.conflicts).toEqual([
      {
        message:
          "A skill file already exists with different content. Wallie will not overwrite user-edited skills.",
        path: skill.path,
        reason: "existing_skill_differs",
      },
    ]);
  });

  it("treats matching skill files as already installed", () => {
    const skill = DEFAULT_WALLIE_SKILLS[0]!;
    const plan = buildRepositoryOnboardingPlan({
      existingFiles: [
        { content: skill.content, exists: true, path: skill.path },
        { content: "existing instructions", exists: true, path: WALLIE_AGENTS_INSTRUCTIONS_PATH },
      ],
      skills: [skill],
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.filesToCreate).toEqual([]);
  });

  it("leaves user-modified retired skills in place without blocking setup", () => {
    const edited = RETIRED_WALLIE_SKILL_FILES.filter(
      ({ path }) => path !== ".agents/skills/land/SKILL.md",
    ).map(({ content, path }) => ({
      content: `${content}- Team note: ping #release first.\n`,
      exists: true,
      path,
    }));
    const plan = buildRepositoryOnboardingPlan({
      existingFiles: [
        ...edited,
        // A directory or symlink at a retired path is not Wallie's file either.
        { content: null, exists: true, path: ".agents/skills/land/SKILL.md" },
      ],
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.filesToDelete).toEqual([]);
    expect(plan.filesToCreate).toHaveLength(DEFAULT_WALLIE_SKILLS.length + 1);
  });

  it("routes visual proofs through the validation plan instead of screenshot commits", () => {
    const screenshotSkill = DEFAULT_WALLIE_SKILLS.find((skill) => skill.name === "screenshot");
    expect(screenshotSkill).toBeDefined();
    const content = screenshotSkill!.content;

    expect(content).toContain("Do not commit screenshots");
    expect(content).toContain("$WALLIE_EVIDENCE_DIR");
    expect(content).toContain("kind");
    expect(content).not.toContain("git revert");
    expect(content).toContain("Do not push branches");
    expect(WALLIE_AGENTS_INSTRUCTIONS).toContain("never commit screenshots");
  });

  it("keeps commits local and under Wallie's sandbox identity", () => {
    const commit = DEFAULT_WALLIE_SKILLS.find((skill) => skill.name === "commit")!.content;

    expect(commit).toContain("configured Git author and committer");
    expect(commit).toContain("`--author`");
    expect(commit).toContain("`GIT_AUTHOR_*`");
    expect(commit).toContain("`GIT_COMMITTER_*`");
    expect(commit).toContain("`Co-authored-by`");
    expect(commit).toContain("Do not bypass hooks with `--no-verify`.");
    expect(commit).toContain("Wallie's trusted publisher captures them after the run");
  });
});
