import { describe, expect, it, vi } from "vitest";

import {
  loadSessionRepositoryOptionsWithPrimary,
  resolveDefaultSessionRepositoryId,
} from "@/features/sessions/repository-options";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const DEFAULT_FACTORY_ID = "00000000-0000-4000-8000-000000000010";

type RepositoryRow = { factory_id: string; full_name: string; id: string };

function buildSupabase(input: {
  primary?: { github_repository_id: string } | null;
  primaryError?: Error;
  rows: RepositoryRow[];
}) {
  let selected = input.rows;
  const repositories = {
    eq: vi.fn((column: string, value: unknown) => {
      if (column === "factory_id") selected = selected.filter((row) => row.factory_id === value);
      return repositories;
    }),
    order: vi.fn(() => repositories),
    range: vi.fn(async (from: number, to: number) => ({
      data: selected.slice(from, to + 1),
      error: null,
    })),
    select: vi.fn(() => repositories),
  };
  const profiles = {
    eq: vi.fn(() => profiles),
    maybeSingle: vi.fn(async () => ({
      data: input.primary ?? null,
      error: input.primaryError ?? null,
    })),
    select: vi.fn(() => profiles),
  };
  const supabase = {
    from: vi.fn((table: string) =>
      table === "workspace_repository_profiles" ? profiles : repositories,
    ),
  };
  return { profiles, repositories, supabase };
}

function load(supabase: unknown) {
  return loadSessionRepositoryOptionsWithPrimary({
    factoryId: DEFAULT_FACTORY_ID,
    supabase: supabase as never,
    workspaceId: WORKSPACE_ID,
  });
}

const API = { factory_id: DEFAULT_FACTORY_ID, full_name: "acme/api", id: "repo-api" };
const WEB = { factory_id: DEFAULT_FACTORY_ID, full_name: "acme/web", id: "repo-web" };
const BENCH = {
  factory_id: "00000000-0000-4000-8000-000000000020",
  full_name: "example/bench",
  id: "repo-bench",
};

describe("loadSessionRepositoryOptionsWithPrimary", () => {
  it("returns valid default-owned repositories but excludes a non-default repo even for a workspace operator", async () => {
    const { profiles, repositories, supabase } = buildSupabase({
      primary: { github_repository_id: "repo-web" },
      rows: [API, WEB, BENCH],
    });

    await expect(load(supabase)).resolves.toEqual({
      primaryGithubRepositoryId: "repo-web",
      repositoryOptions: [
        { fullName: "acme/api", id: "repo-api" },
        { fullName: "acme/web", id: "repo-web" },
      ],
    });
    expect(repositories.eq).toHaveBeenCalledWith("factory_id", DEFAULT_FACTORY_ID);
    expect(profiles.eq.mock.calls).toEqual([
      ["workspace_id", WORKSPACE_ID],
      ["is_primary", true],
    ]);
  });

  it("reports no primary when the workspace has none or the options do not include it", async () => {
    for (const primary of [null, { github_repository_id: BENCH.id }]) {
      const { supabase } = buildSupabase({ primary, rows: [API, WEB, BENCH] });
      await expect(load(supabase)).resolves.toMatchObject({ primaryGithubRepositoryId: null });
    }
  });

  it("fails when the primary repository cannot be read", async () => {
    const primaryError = new Error("profile read failed");
    const { supabase } = buildSupabase({ primaryError, rows: [API] });
    await expect(load(supabase)).rejects.toBe(primaryError);
  });

  it("reads the primary repository once however many pages of repositories it lists", async () => {
    const rows = Array.from({ length: 2_001 }, (_, index) => ({
      ...API,
      full_name: `acme/service-${index}`,
      id: `repo-${index}`,
    }));
    const { profiles, repositories, supabase } = buildSupabase({
      primary: { github_repository_id: "repo-2000" },
      rows,
    });

    const result = await load(supabase);

    expect(result.repositoryOptions).toHaveLength(2_001);
    expect(result.primaryGithubRepositoryId).toBe("repo-2000");
    expect(repositories.range).toHaveBeenCalledTimes(3);
    expect(profiles.maybeSingle).toHaveBeenCalledTimes(1);
    // Embedding the profile would read, and authorize, one more row per repository.
    for (const [columns] of repositories.select.mock.calls as unknown as [string][])
      expect(columns).not.toContain("workspace_repository_profiles");
  });
});

describe("resolveDefaultSessionRepositoryId", () => {
  const repositoryOptions = [
    { fullName: "acme/api", id: "repo-api" },
    { fullName: "acme/web", id: "repo-web" },
  ];

  it("prefers an available primary returned with the option set", () => {
    expect(
      resolveDefaultSessionRepositoryId({
        primaryGithubRepositoryId: "repo-web",
        repositoryOptions,
        selectedGithubRepositoryId: "repo-api",
      }),
    ).toBe("repo-web");
  });

  it("falls back through the selected option, first option, and empty set", () => {
    expect(
      resolveDefaultSessionRepositoryId({
        primaryGithubRepositoryId: "repo-archived",
        repositoryOptions,
        selectedGithubRepositoryId: "repo-web",
      }),
    ).toBe("repo-web");
    expect(
      resolveDefaultSessionRepositoryId({
        primaryGithubRepositoryId: null,
        repositoryOptions,
        selectedGithubRepositoryId: "repo-archived",
      }),
    ).toBe("repo-api");
    expect(
      resolveDefaultSessionRepositoryId({
        primaryGithubRepositoryId: null,
        repositoryOptions: [],
        selectedGithubRepositoryId: null,
      }),
    ).toBeNull();
  });
});
