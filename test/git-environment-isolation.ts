// Vitest setup file: git fixtures in temp directories never touch this checkout.
//
// The pre-push hook (`pnpm check:changed --committed`) inherits `GIT_DIR` and
// friends from `git push`. Tests that shell out to `git init --bare`,
// `git config` and `git commit` in a temp directory then operate on the real
// repository instead: once, a pipeline git test pushed a `fixture` commit that
// replaced the whole tree, and set `core.bare = true` in the shared config.
// Clear them before any test runs, so every child process inherits a clean env.
import { join } from "node:path";

import { REPOSITORY_LOCAL_GIT_ENV } from "../src/lib/verification/git-environment";

for (const name of REPOSITORY_LOCAL_GIT_ENV) delete process.env[name];

// Git runs `maintenance --auto` after a commit, a fetch or a received push, and
// newer versions detach it. It then writes into a repository that a test is
// reading or removing. The config file turns that off, also in a repository that
// receives a push, which ignores injected config. The injected setting covers
// the fixtures that skip system config.
process.env.GIT_CONFIG_SYSTEM = join(import.meta.dirname, "gitconfig");
const injected = Number(process.env.GIT_CONFIG_COUNT ?? 0);
const keys = Array.from({ length: injected }, (_, at) => process.env[`GIT_CONFIG_KEY_${at}`]);
if (!keys.includes("maintenance.auto")) {
  process.env[`GIT_CONFIG_KEY_${injected}`] = "maintenance.auto";
  process.env[`GIT_CONFIG_VALUE_${injected}`] = "false";
  process.env.GIT_CONFIG_COUNT = String(injected + 1);
}
