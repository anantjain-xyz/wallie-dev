import { describe, expect, it } from "vitest";

import {
  repositoryChecklistBlockedReason,
  repositoryChecklistModel,
} from "./repository-checklist-model";

describe("repositoryChecklistModel", () => {
  it("locks skills and commands until a repository is chosen", () => {
    expect(repositoryChecklistModel({ commandsSaved: false, skillsStatus: null })).toEqual({
      commands: "locked",
      primary: "repository",
      repository: "todo",
      skills: "locked",
    });
  });

  it("puts skills that need work ahead of unsaved commands", () => {
    for (const skillsStatus of ["not_set_up", "placeholder", "conflict", "error"] as const) {
      expect(repositoryChecklistModel({ commandsSaved: false, skillsStatus }).primary).toBe(
        "skills",
      );
    }
    expect(
      repositoryChecklistModel({ commandsSaved: false, skillsStatus: "conflict" }).skills,
    ).toBe("attention");
  });

  it("moves on to the commands while the setup pull request waits for a merge", () => {
    expect(repositoryChecklistModel({ commandsSaved: false, skillsStatus: "pr_open" })).toEqual({
      commands: "todo",
      primary: "commands",
      repository: "done",
      skills: "waiting",
    });
  });

  it("leaves no checklist primary once only the merge remains, so Continue leads", () => {
    expect(repositoryChecklistModel({ commandsSaved: true, skillsStatus: "pr_open" })).toEqual({
      commands: "done",
      primary: null,
      repository: "done",
      skills: "waiting",
    });
    expect(repositoryChecklistModel({ commandsSaved: true, skillsStatus: "ready" }).primary).toBe(
      null,
    );
  });
});

describe("repositoryChecklistBlockedReason", () => {
  it("names the first unfinished item", () => {
    expect(repositoryChecklistBlockedReason({ commandsSaved: true, skillsStatus: null })).toBe(
      "Choose a repository to continue.",
    );
    expect(
      repositoryChecklistBlockedReason({ commandsSaved: true, skillsStatus: "not_set_up" }),
    ).toBe("Prepare Wallie skills to continue.");
    expect(
      repositoryChecklistBlockedReason({ commandsSaved: true, skillsStatus: "conflict" }),
    ).toBe("Resolve the skill file conflicts to continue.");
    expect(repositoryChecklistBlockedReason({ commandsSaved: true, skillsStatus: "error" })).toBe(
      "Prepare Wallie skills again to continue.",
    );
    expect(
      repositoryChecklistBlockedReason({ commandsSaved: false, skillsStatus: "pr_open" }),
    ).toBe("Save the setup commands to continue.");
  });

  it("lets setup continue with the pull request still open", () => {
    expect(
      repositoryChecklistBlockedReason({ commandsSaved: true, skillsStatus: "pr_open" }),
    ).toBeNull();
  });
});
