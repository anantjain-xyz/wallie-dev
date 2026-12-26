import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  context: vi.fn(),
  from: vi.fn(),
  getCookie: vi.fn(),
  readOnboarding: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocked.getCookie }),
}));

vi.mock("@/features/workspaces/authenticated-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/workspaces/authenticated-context")>()),
  loadAuthenticatedWorkspaceContext: mocked.context,
}));

import { loadSessionListPageData } from "@/features/sessions/list/data";
import { sessionListPreferencesCookieName } from "@/features/sessions/list/sessions-list-preferences";

const primary = { id: "main-factory", name: "Main factory" };
const secondary = { id: "second-factory", name: "Second factory" };

beforeEach(() => {
  vi.resetAllMocks();
  mocked.readOnboarding.mockResolvedValue({ data: null, error: null });
  mocked.from.mockReturnValue({
    select: () => ({ eq: () => ({ maybeSingle: mocked.readOnboarding }) }),
  });
  mocked.context.mockImplementation(async (slug: string) => ({
    currentMember: { id: "member-1", is_active: true, kind: "human", role: "member" },
    user: { id: "user-1" },
    workspace: { id: "workspace-1", slug },
    supabase: { from: mocked.from, rpc: mocked.rpc },
  }));
});

describe("sessions list reads", () => {
  beforeEach(() => mocked.rpc.mockResolvedValue({ data: { sessions: [] }, error: null }));

  it("asks for the sessions while the onboarding read is pending, and never reads the profile", async () => {
    let answer!: (result: unknown) => void;
    mocked.readOnboarding.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    const loading = loadSessionListPageData("acme", {}, [primary]);
    await vi.waitFor(() => expect(mocked.rpc).toHaveBeenCalledOnce());
    answer({ data: { current_step: "repository", status: "in_progress" }, error: null });

    expect((await loading).onboarding).toEqual({
      currentStep: "repository",
      status: "in_progress",
    });
    expect(mocked.from.mock.calls).toEqual([["workspace_onboarding"]]);
  });

  it("shares one onboarding read with the layout on a full page load", async () => {
    // React's cache() only memoizes inside a server render, so stand in for one request.
    vi.resetModules();
    vi.doMock("react", async (importOriginal) => ({
      ...(await importOriginal<typeof import("react")>()),
      cache: (load: (key: string) => unknown) => {
        const loaded = new Map<string, unknown>();
        return (key: string) => {
          if (!loaded.has(key)) loaded.set(key, load(key));
          return loaded.get(key);
        };
      },
    }));
    try {
      const { loadWorkspaceLayoutContext } =
        await import("@/features/workspaces/workspace-layout-data");
      const { loadSessionListPageData: loadPage } = await import("@/features/sessions/list/data");
      await Promise.all([loadWorkspaceLayoutContext("acme"), loadPage("acme", {}, [primary])]);
    } finally {
      vi.doUnmock("react");
      vi.resetModules();
    }
    expect(mocked.from.mock.calls.map(([table]) => table).sort()).toEqual([
      "profiles",
      "workspace_onboarding",
    ]);
  });

  it("still fails when the onboarding read fails", async () => {
    const error = new Error("onboarding unavailable");
    mocked.readOnboarding.mockResolvedValue({ data: null, error });
    await expect(loadSessionListPageData("acme", {}, [primary])).rejects.toBe(error);
  });

  it("reads nothing when the workspace is not accessible", async () => {
    mocked.context.mockRejectedValue(new Error("NOT_FOUND"));
    await expect(loadSessionListPageData("acme", {}, [primary])).rejects.toThrow("NOT_FOUND");
    expect(mocked.from).not.toHaveBeenCalled();
    expect(mocked.rpc).not.toHaveBeenCalled();
  });
});

describe("sessions list server filter restoration", () => {
  beforeEach(() => {
    mocked.getCookie.mockReturnValue({
      value: encodeURIComponent(
        JSON.stringify({ scope: "all", sort: "oldest", stageSlug: "build" }),
      ),
    });
    mocked.rpc.mockResolvedValue({ data: { sessions: [] }, error: null });
  });

  it("applies saved filters to the first and only list query", async () => {
    const data = await loadSessionListPageData("acme", { q: "auth", create: "1" }, [primary]);

    expect(mocked.getCookie).toHaveBeenCalledWith(sessionListPreferencesCookieName("acme"));
    expect(mocked.rpc).toHaveBeenCalledExactlyOnceWith(
      "get_session_list_page",
      expect.objectContaining({
        session_scope: "all",
        sort_key: "oldest",
        stage_filter_slug: "build",
        search_query: "auth",
        target_factory_id: primary.id,
      }),
    );
    expect(data.queryState).toEqual({
      cursor: null,
      query: "auth",
      scope: "all",
      sort: "oldest",
      stageSlug: "build",
    });
  });

  it.each([
    { scope: "active" },
    { scope: "invalid" },
    { scope: "" },
    { stage: "" },
    { sort: "updated" },
    { cursor: "page-2" },
    { cursor: "" },
  ])("respects explicit URL filters and pagination: %j", async (search) => {
    const data = await loadSessionListPageData("acme", search, [primary]);
    expect(data.queryState.scope).toBe("active");
    expect(data.queryState.sort).toBe("updated");
    expect(mocked.rpc).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, { value: "%invalid" }])(
    "uses defaults for a missing or malformed cookie",
    async (cookie) => {
      mocked.getCookie.mockReturnValue(cookie);
      const data = await loadSessionListPageData("acme", {}, [primary]);
      expect(data.queryState).toEqual({
        cursor: null,
        query: "",
        scope: "active",
        sort: "updated",
        stageSlug: null,
      });
      expect(mocked.rpc).toHaveBeenCalledTimes(1);
    },
  );
});

describe("list run-status payload compatibility", () => {
  beforeEach(() => {
    mocked.getCookie.mockReturnValue(undefined);
  });

  it("sends display status and the cursor together to the bounded SQL query", async () => {
    mocked.rpc.mockResolvedValue({ data: { sessions: [] }, error: null });
    const id = "11111111-1111-4111-8111-111111111111";
    const updatedAt = "2026-11-25T00:00:00.000Z";
    const cursor = Buffer.from(
      JSON.stringify({ id, updatedAt, number: 51, sort: "number" }),
    ).toString("base64url");
    const data = await loadSessionListPageData(
      "acme",
      {
        cursor,
        q: "#42",
        sort: "number",
        status: "failed",
      },
      [primary],
    );

    expect(mocked.rpc).toHaveBeenCalledExactlyOnceWith(
      "get_session_list_page",
      expect.objectContaining({
        cursor_id: id,
        cursor_number: 51,
        page_limit: 50,
        search_query: "#42",
        status_filter: "failed",
      }),
    );
    expect(data.queryState).toMatchObject({ cursor, stageSlug: null, status: "failed" });
  });

  it("normalizes older payloads and preserves latest run states", async () => {
    mocked.rpc.mockResolvedValue({
      data: {
        sessions: [
          { id: "old", number: 1 },
          { id: "failed", number: 2, latestRunStatus: "error" },
          { id: "retry", number: 3, latestRunStatus: "running" },
        ],
      },
      error: null,
    });
    const data = await loadSessionListPageData("acme", {}, [primary]);
    expect(data.sessions.map((session) => session.latestRunStatus)).toEqual([
      null,
      "error",
      "running",
    ]);
  });

  it("defaults scope counts to zero when the payload omits them", async () => {
    mocked.rpc.mockResolvedValue({ data: { sessions: [] }, error: null });
    const withoutFacets = await loadSessionListPageData("acme", {}, [primary]);
    expect(withoutFacets.scopeFacets).toEqual({ active: 0, all: 0, archived: 0 });

    mocked.rpc.mockResolvedValue({
      data: { scopeFacets: { active: 3, all: 5, archived: 2 }, sessions: [] },
      error: null,
    });
    const withFacets = await loadSessionListPageData("acme", {}, [primary]);
    expect(withFacets.scopeFacets).toEqual({ active: 3, all: 5, archived: 2 });
  });
});

describe("active factory Session List", () => {
  it("merges scoped rows in database order before taking a page and sums both session slices", async () => {
    const factories = [primary, secondary];
    const rows = Array.from({ length: 52 }, (_, index) => ({
      id: `session-${index + 1}`,
      number: index + 1,
      pipelineId: factories[index % 2].id,
      updatedAt: `2026-11-25T12:00:00.123${String(index).padStart(3, "0")}+00:00`,
    }));
    mocked.rpc.mockImplementation(async (_name, { target_factory_id }) => ({
      data: {
        sessions: rows.filter(({ pipelineId }) => pipelineId === target_factory_id).reverse(),
        hasAnySession: true,
        scopeFacets: { active: 24, archived: 2, all: 26 },
        stageFacets: [{ count: 26, name: "Plan", slug: "plan", position: 0 }],
      },
      error: null,
    }));
    const page = await loadSessionListPageData(
      "acme",
      { factory: "all", q: "#1", scope: "all" },
      factories,
    );
    expect(mocked.rpc.mock.calls.map(([, args]) => args.target_factory_id)).toEqual(
      factories.map(({ id }) => id),
    );
    expect(page.sessions).toHaveLength(50);
    expect(page.sessions.slice(0, 3).map(({ number }) => number)).toEqual([1, 52, 51]);
    expect(page.sessions.at(-1)?.number).toBe(4);
    expect(page.scopeFacets).toEqual({ active: 48, archived: 4, all: 52 });
    expect(page.stageFacets).toEqual([{ count: 52, name: "Plan", slug: "plan", position: 0 }]);
    expect(page.factoriesByPipeline).toEqual({ [primary.id]: primary, [secondary.id]: secondary });
    expect(page.hasMore).toBe(true);
    expect(JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString())).toMatchObject({
      id: rows[3].id,
      number: 4,
      updatedAt: rows[3].updatedAt,
    });
  });

  it("does not read the whole workspace when no active factory is visible", async () => {
    const page = await loadSessionListPageData("acme", { factory: "all", scope: "archived" }, []);
    expect(mocked.rpc).not.toHaveBeenCalled();
    expect(page).toMatchObject({
      hasAnySession: false,
      nextCursor: null,
      sessions: [],
      scopeFacets: { active: 0, all: 0, archived: 0 },
      stageFacets: [],
    });
  });
});
