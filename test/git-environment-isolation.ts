// Vitest setup file: git fixtures in temp directories never touch this checkout.
//
// The pre-push hook (`pnpm check:changed --committed`) inherits `GIT_DIR` and
// friends from `git push`. Tests that shell out to `git init --bare`,
// `git config` and `git commit` in a temp directory then operate on the real
// repository instead: once, a pipeline git test pushed a `fixture` commit that
// replaced the whole tree, and set `core.bare = true` in the shared config.
// Clear them before any test runs, so every child process inherits a clean env.
import { REPOSITORY_LOCAL_GIT_ENV } from "../src/lib/verification/git-environment";

for (const name of REPOSITORY_LOCAL_GIT_ENV) delete process.env[name];
