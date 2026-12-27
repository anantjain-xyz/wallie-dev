import { execFileSync } from "node:child_process";

import { withoutRepositoryGitEnv } from "./git-environment";

/**
 * Runs Git in a fixture repository with a fixed identity. Under the pre-push hook this process
 * inherits GIT_DIR; without the cleaned environment the command would act on this repository.
 */
export function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args],
    {
      cwd,
      encoding: "utf8",
      env: withoutRepositoryGitEnv(process.env),
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
}
