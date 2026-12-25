import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { loadWorkspaceGitHubData } from "@/features/github/data";
import type { Database } from "@/lib/supabase/database.types";

const MAX_ROWS = 1000;

/** Answers like PostgREST: a page of the ordered table, never more than `max_rows`. */
function adminWith(
  tables: Record<string, Record<string, unknown>[]>,
  afterRequest: (table: string) => void = () => {},
) {
  return createClient<Database>("http://localhost:54321", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(new Request(input, init).url);
        const table = url.pathname.split("/").at(-1)!;
        const key = url.searchParams.get("order")!.split(".")[0]!;
        if (table !== "github_installations") expect(key).toMatch(/^(github_repository_)?id$/);
        const after = url.searchParams.get(key)?.replace("gt.", "") ?? "";
        const limit = Math.min(Number(url.searchParams.get("limit") ?? MAX_ROWS), MAX_ROWS);
        const page = tables[table]!.filter((row) => String(row[key]) > after)
          .sort((a, b) => (String(a[key]) < String(b[key]) ? -1 : 1))
          .slice(0, limit);
        afterRequest(table);
        return Response.json(page);
      },
    },
  });
}

describe("loadWorkspaceGitHubData", () => {
  it.each([0, 1, 500, 1000, 1201])(
    "lists all %i repositories with their setup state and profile",
    async (count) => {
      const ids = Array.from(
        { length: count },
        (_, index) => `repo-${String(index).padStart(4, "0")}`,
      );
      const data = await loadWorkspaceGitHubData(
        adminWith({
          github_installations: [],
          github_repositories: ids.map((id) => ({ id, full_name: `acme/${id}` })),
          repository_onboarding_status: ids.map((id) => ({
            github_repository_id: id,
            status: "ready",
          })),
          workspace_repository_profiles: ids.map((id, index) => ({
            id: `profile-${id}`,
            github_repository_id: id,
            inference_sources: [],
            is_primary: index === count - 1,
          })),
        }),
        "workspace-1",
      );

      expect(data.repositories.map(({ id }) => id)).toEqual(ids);
      expect(data.repositories.every(({ onboarding }) => onboarding.status === "ready")).toBe(true);
      expect(data.repositories.every(({ id, profile }) => profile?.githubRepositoryId === id)).toBe(
        true,
      );
      expect(data.primaryProfile?.githubRepositoryId).toBe(ids.at(-1));
    },
  );

  it("lists each repository once, by name, while a sync adds and removes others", async () => {
    // IDs run opposite to names, so the order cannot come from the pages.
    const rows = Array.from({ length: 900 }, (_, index) => ({
      id: `repo-${String(index + 100).padStart(4, "0")}`,
      full_name: `acme/app-${String(9999 - index)}`,
    }));
    let synced = false;
    const kept = rows.filter((row) => row.id !== "repo-0100");
    const tables = {
      github_installations: [],
      github_repositories: rows,
      repository_onboarding_status: [],
      workspace_repository_profiles: [],
    };
    const data = await loadWorkspaceGitHubData(
      adminWith(tables, (table) => {
        if (table !== "github_repositories" || synced) return;
        synced = true;
        tables.github_repositories = [
          { id: "repo-0000", full_name: "acme/new-1" },
          { id: "repo-0001", full_name: "acme/new-2" },
          ...kept,
        ];
      }),
      "workspace-1",
    );

    expect(synced).toBe(true);
    expect(data.repositories.map(({ id }) => id)).toEqual(rows.map(({ id }) => id).reverse());
  });
});
