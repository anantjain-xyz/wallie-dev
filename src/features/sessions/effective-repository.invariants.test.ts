import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { resolveEffectiveSessionRepository } from "./effective-repository";

const bools = [true, false];
const states = bools.flatMap((ownWorkspace) =>
  bools.flatMap((ownFactory) =>
    bools.flatMap((suspended) =>
      bools.flatMap((ownInstallation) =>
        bools.map((archived) => ({
          archived,
          ownFactory,
          ownInstallation,
          ownWorkspace,
          suspended,
        })),
      ),
    ),
  ),
);
type RepositoryState = (typeof states)[number];

/** PostgREST over one repository: `eq` filters, and filters on an inner-joined installation. */
function database(state: RepositoryState) {
  const row = {
    id: "repository",
    workspace_id: state.ownWorkspace ? "workspace" : "other-workspace",
    factory_id: state.ownFactory ? "factory" : "other-factory",
    github_installation_id: "installation",
    full_name: "acme/app",
    html_url: "https://github.test/acme/app",
    private: true,
    default_programming_language: null,
    default_branch: "main",
    is_archived: state.archived,
  };
  const installation = {
    workspace_id: state.ownInstallation ? "workspace" : "other-workspace",
    suspended: state.suspended,
  };
  return createClient<Database>("http://localhost:9999", "test-service-role", {
    global: {
      fetch: async (request: string | URL | Request) => {
        const url = new URL(request instanceof Request ? request.url : request);
        expect(url.pathname).toBe("/rest/v1/github_repositories");
        const joined = url.searchParams.get("select")?.includes("github_installations!inner");
        const values = new Map<string, unknown>([
          ...Object.entries(row),
          ...Object.entries(installation).map(
            ([key, value]) => [`github_installations.${key}`, value] as const,
          ),
        ]);
        const matches = [...url.searchParams].every(
          ([key, filter]) =>
            key === "select" ||
            // Without an inner join a filter on the installation does not remove the repository.
            (key.startsWith("github_installations.") && !joined) ||
            filter === `eq.${String(values.get(key))}`,
        );
        return Response.json(matches ? [row] : []);
      },
    },
  });
}

describe("resolveEffectiveSessionRepository", () => {
  // Fix: 45e0bb8d (#663)
  it("gives a job its pinned repository only while that belongs to the session workspace and factory and its installation is not suspended, and never another one", async () => {
    for (const state of states) {
      const usable =
        state.ownWorkspace && state.ownFactory && state.ownInstallation && !state.suspended;
      const resolved = await resolveEffectiveSessionRepository({
        factoryId: "factory",
        pinnedRepositoryId: "repository",
        sessionId: "session",
        supabase: database(state),
        workspaceId: "workspace",
      });
      expect(
        {
          archived: resolved.repository?.isArchived,
          found: resolved.repository?.id,
          pinned: resolved.repositoryId,
          source: resolved.source,
        },
        JSON.stringify(state),
      ).toEqual({
        archived: usable ? state.archived : undefined,
        found: usable ? "repository" : undefined,
        pinned: "repository",
        source: "job_git_input",
      });
    }
  });
});
