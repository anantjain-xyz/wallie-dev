// Git exports repository-binding variables to hooks: `GIT_DIR` always when
// pushing from a linked worktree, and `GIT_INDEX_FILE` or `GIT_WORK_TREE` in
// some flows. A child `git` inherits them and then ignores its cwd,
// so a test that runs `git init --bare && git commit` in a temp directory
// commits to, and sets `core.bare` on, the repository being pushed.
//
// These are the variables `git rev-parse --local-env-vars` prints (the ones Git
// clears before it runs a command in a submodule) that choose where Git reads
// and writes: repository, work tree, index and object store. The config
// injection variables on that list (GIT_CONFIG, GIT_CONFIG_PARAMETERS,
// GIT_CONFIG_COUNT) stay: they carry settings the user chose (`git -c`, or an
// environment's URL rewrites and credential options), not a repository.

/** Variables that tie a Git process to one repository, regardless of cwd. */
export const REPOSITORY_LOCAL_GIT_ENV = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
] as const;

/** Config injection Git also lists as local, kept on purpose (see above). */
export const KEPT_GIT_CONFIG_ENV = ["GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];

/** A copy of `env` in which `git` finds its repository from its cwd again. */
export function withoutRepositoryGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of REPOSITORY_LOCAL_GIT_ENV) delete copy[name];
  return copy;
}
