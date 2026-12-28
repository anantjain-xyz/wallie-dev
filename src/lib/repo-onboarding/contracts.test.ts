import { expect, it } from "vitest";

import { mapRepositoryOnboardingRow } from "./contracts";

const row = {
  conflict_report: null,
  installed_skill_version: 8,
  setup_pr_number: 3,
  setup_pr_url: "https://github.com/acme/app/pull/3",
  status: "ready",
  updated_at: "2026-12-01T00:00:00Z",
};

it("reads a status this release does not know as not set up", () => {
  expect(mapRepositoryOnboardingRow(row, "repo-1").status).toBe("ready");
  expect(mapRepositoryOnboardingRow({ ...row, status: "from_a_newer_release" }, "repo-1")).toEqual({
    conflictReport: [],
    githubRepositoryId: "repo-1",
    installedSkillVersion: 8,
    setupPrNumber: 3,
    setupPrUrl: "https://github.com/acme/app/pull/3",
    status: "not_set_up",
    updatedAt: "2026-12-01T00:00:00Z",
  });
  expect(mapRepositoryOnboardingRow(undefined, "repo-1")).toMatchObject({
    status: "not_set_up",
    updatedAt: null,
  });
});
