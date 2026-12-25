import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { loadWorkspaceGitHubData } from "@/features/github/data";
import type { Database } from "@/lib/supabase/database.types";

const MAX_ROWS = 1000;

/** Answers like PostgREST: a page of the ordered table, never more than `max_rows`. */
function adminWith(tables: Record<string, Record<string, unknown>[]>) {
  return createClient<Database>("http://localhost:54321", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(new Request(input, init).url);
        const table = url.pathname.split("/").at(-1)!;
        if (table !== "github_installations")
          expect(url.searchParams.get("order")).toMatch(/\bid\.asc$/);
        const rows = tables[table]!;
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Math.min(Number(url.searchParams.get("limit") ?? MAX_ROWS), MAX_ROWS);
        return Response.json(rows.slice(offset, offset + limit));
      },
    },
  });
}

describe("loadWorkspaceGitHubData", () => {
  it.each([0, 1, 500, 1000, 1201])(
    "lists all %i repositories with their setup state and profile",
    async (count) => {
      const ids = Array.from({ length: count }, (_, index) => `repo-${index}`);
      const data = await loadWorkspaceGitHubData(
        adminWith({
          github_installations: [],
          github_repositories: ids.map((id) => ({ id, full_name: `acme/${id}` })),
          repository_onboarding_status: ids.map((id) => ({
            github_repository_id: id,
            status: "ready",
          })),
          workspace_repository_profiles: ids.map((id, index) => ({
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
});
