import { describe, expect, it } from "vitest";

import { InMemoryDatabase } from "./processor-world.fixtures";
import {
  formatRepositorySetup,
  loadRepositorySetup,
  MAX_SETUP_COMMAND_CHARS,
  MAX_SETUP_ENV_NAMES_CHARS,
  MAX_SETUP_NOTES_CHARS,
} from "./repository-setup";

const empty = {
  package_manager: null,
  install_command: null,
  build_command: null,
  test_command: null,
  env_key_suggestions: [] as string[],
  setup_notes: "",
};

describe("formatRepositorySetup", () => {
  it("lists what was saved and nothing else", () => {
    expect(
      formatRepositorySetup({
        ...empty,
        package_manager: "pnpm",
        install_command: " make install ",
        test_command: "make test",
        env_key_suggestions: ["DATABASE_URL", "REDIS_URL"],
        setup_notes: "Start the database first.\n",
      }),
    ).toBe(
      [
        "Package manager: pnpm",
        "Install command: make install",
        "Test command: make test",
        "Environment variable names: DATABASE_URL, REDIS_URL",
        "Setup notes:\nStart the database first.",
      ].join("\n"),
    );
  });

  it("is empty for a profile without setup", () => {
    expect(formatRepositorySetup(empty)).toBe("");
    expect(formatRepositorySetup({ ...empty, install_command: "  ", setup_notes: " \n" })).toBe("");
  });

  it("drops environment entries that are not plain names, so no value is included", () => {
    const body = formatRepositorySetup({
      ...empty,
      env_key_suggestions: ["API_KEY", "TOKEN=hunter2", "API_KEY", "a b"],
    });
    expect(body).toBe("Environment variable names: API_KEY");
    expect(formatRepositorySetup({ ...empty, env_key_suggestions: ["TOKEN=hunter2"] })).toBe("");
  });

  it("skips environment entries that are not text, which a direct write can store", () => {
    // A text[] column accepts NULL elements and nested arrays; the generated type shows neither.
    const format = (stored: unknown) =>
      formatRepositorySetup({ ...empty, env_key_suggestions: stored as string[] });
    expect(format([null, "API_KEY", null])).toBe("Environment variable names: API_KEY");
    expect(format([null])).toBe("");
    expect(format([["API_KEY", "TOKEN"]])).toBe("");
  });

  it("bounds a row written without the save route's limits and never cuts a command", () => {
    const long = "x".repeat(100_000);
    const body = formatRepositorySetup({
      package_manager: long,
      install_command: long,
      build_command: "y".repeat(MAX_SETUP_COMMAND_CHARS),
      test_command: long,
      env_key_suggestions: Array.from({ length: 5_000 }, (_, index) => `NAME_${index}`),
      setup_notes: `${"n".repeat(MAX_SETUP_NOTES_CHARS - 1)}\u{1F600}${long}`,
    });
    expect(body).toContain("Install command: [Left out: longer than 500 characters]");
    expect(body).toContain(`Build command: ${"y".repeat(MAX_SETUP_COMMAND_CHARS)}\n`);
    expect(body).not.toContain("xx");
    expect(body).toMatch(/NAME_0, .*, \[\d+ more\]\n/);
    expect(body.endsWith("\n[Notes shortened]")).toBe(true);
    expect(body.isWellFormed()).toBe(true);
    expect(body.length).toBeLessThan(
      4 * (MAX_SETUP_COMMAND_CHARS + 60) + MAX_SETUP_ENV_NAMES_CHARS + MAX_SETUP_NOTES_CHARS + 200,
    );
  });
});

describe("loadRepositorySetup", () => {
  const scope = { workspaceId: "ws-1", repositoryId: "repo-1" };
  const row = { ...empty, workspace_id: "ws-1", github_repository_id: "repo-1" };
  const load = (rows: Array<Record<string, unknown>>) =>
    loadRepositorySetup(
      new InMemoryDatabase({ workspace_repository_profiles: rows }, {}, () => undefined).client,
      scope,
    );

  it("reads only this workspace's profile of this repository, primary or not, as untrusted data", async () => {
    const value = await load([
      { ...row, workspace_id: "ws-2", install_command: "other workspace" },
      {
        ...row,
        github_repository_id: "repo-2",
        is_primary: true,
        install_command: "other repository",
      },
      { ...row, is_primary: false, install_command: "make install" },
    ]);
    expect(value).toMatchObject({
      source: "repo.setupProfile",
      trust: "untrusted",
      value: "Install command: make install",
    });
  });

  it("has no value without a profile or with an empty one", async () => {
    await expect(load([])).resolves.toBeUndefined();
    await expect(load([row])).resolves.toBeUndefined();
  });

  it("fails instead of dropping the setup when the profile cannot be read", async () => {
    const database = new InMemoryDatabase({}, {}, () => {
      throw { code: "XX000", message: "unavailable" };
    });
    await expect(loadRepositorySetup(database.client, scope)).rejects.toMatchObject({
      code: "XX000",
    });
  });
});
