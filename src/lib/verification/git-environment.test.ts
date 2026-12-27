import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { REPOSITORY_LOCAL_GIT_ENV, withoutRepositoryGitEnv } from "./git-environment";

/** Config injection Git also lists as local; the module keeps it on purpose. */
const KEPT_GIT_CONFIG_ENV = ["GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];

describe("withoutRepositoryGitEnv", () => {
  it("covers every non-config variable Git clears before entering another repository", () => {
    const local = execFileSync("git", ["rev-parse", "--local-env-vars"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    expect(REPOSITORY_LOCAL_GIT_ENV).toEqual(
      expect.arrayContaining(local.filter((name) => !KEPT_GIT_CONFIG_ENV.includes(name))),
    );
  });

  it("drops repository bindings and keeps everything else", () => {
    const env = withoutRepositoryGitEnv({
      ...Object.fromEntries(REPOSITORY_LOCAL_GIT_ENV.map((name) => [name, "/elsewhere"])),
      GIT_AUTHOR_NAME: "kept",
      GIT_CONFIG_COUNT: "1",
      NODE_ENV: "test",
      PATH: "/usr/bin",
    });
    expect(env).toEqual({
      GIT_AUTHOR_NAME: "kept",
      GIT_CONFIG_COUNT: "1",
      NODE_ENV: "test",
      PATH: "/usr/bin",
    });
  });
});
