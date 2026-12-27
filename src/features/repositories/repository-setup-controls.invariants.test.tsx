import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import {
  CURRENT_WALLIE_SKILL_VERSION,
  REPOSITORY_ONBOARDING_STATUSES,
} from "@/lib/repo-onboarding/contracts";

import { hasCurrentWallieSkills, RepositorySetupControls } from "./repository-setup-controls";

// Fix: 72c6039f (#175)
it("counts skills as current only for a ready repository at exactly the current version, and offers every other ready one the update", () => {
  const version = fc.oneof(
    fc.constantFrom(null, CURRENT_WALLIE_SKILL_VERSION),
    fc.integer({ min: 0, max: CURRENT_WALLIE_SKILL_VERSION + 3 }),
    fc.integer(),
  );
  fc.assert(
    fc.property(
      fc.constantFrom("ready", ...REPOSITORY_ONBOARDING_STATUSES),
      version,
      (status, installedSkillVersion) => {
        const onboarding = {
          conflictReport: [],
          githubRepositoryId: "repo",
          installedSkillHash: null,
          installedSkillVersion,
          lastError: null,
          setupBranchName: null,
          setupPrNumber: null,
          setupPrUrl: null,
          status,
          updatedAt: null,
        };
        const current =
          status === "ready" && installedSkillVersion === CURRENT_WALLIE_SKILL_VERSION;
        expect(hasCurrentWallieSkills(onboarding)).toBe(current);

        const html = renderToStaticMarkup(
          <RepositorySetupControls
            canManage
            onChange={() => undefined}
            setMessage={() => undefined}
            repository={{
              defaultBranch: "main",
              defaultProgrammingLanguage: null,
              description: null,
              fullName: "acme/app",
              htmlUrl: "https://github.com/acme/app",
              id: "repo",
              isArchived: false,
              isPrivate: false,
              name: "app",
              onboarding,
              profile: null,
            }}
            workspaceId="workspace"
          />,
        );
        expect(html.includes("Update skills")).toBe(status === "ready" && !current);
      },
    ),
    { numRuns: 200 },
  );
});
