import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  loadActiveFactoryExecution: vi.fn(),
  loadBrowserSessionFactories: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));
vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadActiveFactoryExecution: mocked.loadActiveFactoryExecution,
}));
vi.mock("@/lib/sessions/browser-factory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sessions/browser-factory")>()),
  loadBrowserSessionFactories: mocked.loadBrowserSessionFactories,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { GET } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const FACTORY_ID = "00000000-0000-4000-8000-000000000009";
const bools = [true, false];
const repositories = bools
  .flatMap((bound) =>
    bools.flatMap((ownWorkspace) =>
      bools.flatMap((ownFactory) =>
        bools.flatMap((archived) =>
          bools.flatMap((suspended) =>
            bools.map((ownInstallation) => ({
              archived,
              bound,
              ownFactory,
              ownInstallation,
              ownWorkspace,
              suspended,
            })),
          ),
        ),
      ),
    ),
  )
  .map((state, index) => ({
    state,
    values: new Map<string, unknown>([
      ["id", `repository-${index}`],
      ["full_name", `acme/${String(index).padStart(3, "0")}`],
      ["workspace_id", state.ownWorkspace ? WORKSPACE_ID : "other"],
      ["factory_id", state.ownFactory ? FACTORY_ID : "other"],
      ["is_archived", state.archived],
      ["github_installations.workspace_id", state.ownInstallation ? WORKSPACE_ID : "other"],
      ["github_installations.suspended", state.suspended],
    ]),
  }));

/** PostgREST over the repositories: `eq` and `in` filters, also on an inner-joined installation. */
const supabase = createClient<Database>("http://localhost:9999", "test-key", {
  global: {
    fetch: async (request: string | URL | Request) => {
      const url = new URL(request instanceof Request ? request.url : request);
      expect(url.pathname).toBe("/rest/v1/github_repositories");
      const joined = url.searchParams.get("select")?.includes("github_installations!inner");
      const rows = repositories.filter(({ values }) =>
        [...url.searchParams].every(([key, filter]) => {
          if (key === "select" || key === "order") return true;
          if (key.startsWith("github_installations.") && !joined) return true;
          const value = String(values.get(key));
          return filter.startsWith("in.(")
            ? filter.slice(4, -1).split(",").includes(value)
            : filter === `eq.${value}`;
        }),
      );
      return Response.json(
        rows.map(({ values }) => ({ id: values.get("id"), full_name: values.get("full_name") })),
      );
    },
  },
});

// Fix: 45e0bb8d (#663)
it("offers a session of a published definition exactly its bound repositories that are unarchived, in its workspace and factory, and on an installation that is not suspended", async () => {
  const bound = repositories.filter(({ state }) => state.bound);
  const usable = bound
    .filter(
      ({ state }) =>
        state.ownWorkspace &&
        state.ownFactory &&
        !state.archived &&
        !state.suspended &&
        state.ownInstallation,
    )
    .map(({ values }) => values.get("id"));
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: {
      currentMember: { id: "member", is_active: true, kind: "human", role: "member" },
      supabase,
      user: { id: "user" },
      workspace: { id: WORKSPACE_ID, slug: "acme" },
    },
  });
  mocked.loadBrowserSessionFactories.mockResolvedValue([
    { id: FACTORY_ID, isDefault: true, name: "Factory", status: "active" },
  ]);
  // Every bound repository is once the default one, the others are alternates.
  for (const { values } of bound) {
    mocked.loadActiveFactoryExecution.mockResolvedValue({
      canonicalDigest: "digest",
      factoryId: FACTORY_ID,
      pipelineId: "pipeline",
      repositoryId: values.get("id"),
      stages: [],
      writableRepositoryIds: bound
        .map((repository) => repository.values.get("id"))
        .filter((id) => id !== values.get("id")),
    });
    const response = await GET(new Request(`http://localhost/options?factoryId=${FACTORY_ID}`), {
      params: Promise.resolve({ workspaceId: WORKSPACE_ID }),
    });
    const body = (await response.json()) as { repositoryOptions: { id: string }[] };
    expect(body.repositoryOptions.map(({ id }) => id)).toEqual(usable);
  }
});
