import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  loadAuthenticatedWorkspaceContext: vi.fn(),
  loadWorkspaceRunCatalogPage: vi.fn(),
  RunCatalogCursorError: class extends Error {},
  RunCatalogWorkspaceUnavailableError: class extends Error {},
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: mocked.loadAuthenticatedWorkspaceContext,
}));
vi.mock("@/features/wallie/run-catalog", () => ({
  loadWorkspaceRunCatalogPage: mocked.loadWorkspaceRunCatalogPage,
  RunCatalogCursorError: mocked.RunCatalogCursorError,
  RunCatalogWorkspaceUnavailableError: mocked.RunCatalogWorkspaceUnavailableError,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import { loadRunsListData } from "@/features/wallie/runs-list-data";

const supabase = {};
const factories = [{ id: "visible-factory", name: "Release team" }];
beforeEach(() => {
  vi.resetAllMocks();
  mocked.loadAuthenticatedWorkspaceContext.mockResolvedValue({
    supabase,
    workspace: { id: "authorized-workspace", slug: "canonical" },
  });
});

describe("Runs page data", () => {
  it("reuses the catalog owner with the authenticated canonical workspace and validated query", async () => {
    const page = { runs: [], nextCursor: null };
    mocked.loadWorkspaceRunCatalogPage.mockResolvedValue(page);
    const data = await loadRunsListData(
      "requested",
      {
        status: "error",
        provider: "codex",
        limit: "20",
      },
      factories,
    );
    const scope = {
      supabase,
      workspaceId: "authorized-workspace",
      workspaceSlug: "canonical",
      browseFactoryIds: ["visible-factory"],
    };
    expect(mocked.loadWorkspaceRunCatalogPage).toHaveBeenCalledTimes(4);
    expect(mocked.loadWorkspaceRunCatalogPage).toHaveBeenNthCalledWith(1, {
      ...scope,
      query: { status: "error", provider: "codex", limit: 20 },
    });
    // In flight keeps the other filters but always reads every unfinished status, one full page each.
    for (const [index, status] of ["running", "started", "queued"].entries()) {
      expect(mocked.loadWorkspaceRunCatalogPage).toHaveBeenNthCalledWith(index + 2, {
        ...scope,
        query: { provider: "codex", status, cursor: undefined, limit: 50 },
      });
    }
    expect(data.state).toEqual({ kind: "ready", page });
  });

  it("marks an in-flight status read that hit its page limit and keeps the table when it fails", async () => {
    const queued = { id: "queued-run" };
    mocked.loadWorkspaceRunCatalogPage.mockImplementation(async ({ query }) =>
      query.status === "queued"
        ? { runs: [queued], nextCursor: "more" }
        : { runs: [], nextCursor: null },
    );
    const data = await loadRunsListData("requested", {}, factories);
    expect(data.inFlight).toEqual({
      kind: "ready",
      runs: [queued],
      truncated: { running: false, started: false, queued: true },
    });

    mocked.loadWorkspaceRunCatalogPage.mockImplementation(async ({ query }) => {
      if (query.status === "running") throw new Error("private connection details");
      return { runs: [], nextCursor: null };
    });
    const partial = await loadRunsListData("requested", {}, factories);
    expect(partial.state).toEqual({ kind: "ready", page: { runs: [], nextCursor: null } });
    expect(partial.inFlight).toEqual({ kind: "error" });
  });

  it("does not fetch a catalog for invalid filters", async () => {
    const data = await loadRunsListData("requested", { provider: "invalid" }, factories);
    expect(data.state).toEqual({ kind: "invalid-query" });
    expect(mocked.loadWorkspaceRunCatalogPage).not.toHaveBeenCalled();
  });

  it("uses only authenticated factory names on the cross-factory list", async () => {
    mocked.loadWorkspaceRunCatalogPage.mockResolvedValue({ runs: [], nextCursor: null });

    expect((await loadRunsListData("requested", {}, factories)).factoryNames).toEqual({
      "visible-factory": "Release team",
    });
    expect(
      (await loadRunsListData("requested", {}, factories, "visible-factory")).factoryNames,
    ).toBeUndefined();
  });

  it("keeps an invalid cursor distinct from an empty result and preserves valid filters", async () => {
    mocked.loadWorkspaceRunCatalogPage.mockRejectedValue(new mocked.RunCatalogCursorError());
    const data = await loadRunsListData(
      "requested",
      { cursor: "stale", status: "error" },
      factories,
    );
    expect(data).toMatchObject({
      query: { cursor: "stale", status: "error" },
      state: { kind: "invalid-cursor" },
    });
  });

  it("does not render stale rows after workspace access is revoked", async () => {
    mocked.loadWorkspaceRunCatalogPage.mockRejectedValue(
      new mocked.RunCatalogWorkspaceUnavailableError(),
    );
    await expect(loadRunsListData("requested", {}, factories)).rejects.toThrow("NOT_FOUND");
  });

  it("returns a recoverable error without internal database details", async () => {
    mocked.loadWorkspaceRunCatalogPage.mockRejectedValue(new Error("private connection details"));
    const data = await loadRunsListData("requested", {}, factories);
    expect(data.state).toEqual({ kind: "error" });
    expect(JSON.stringify(data)).not.toContain("private connection details");
  });
});
