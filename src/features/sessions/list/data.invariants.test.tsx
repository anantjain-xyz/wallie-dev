// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { RequestCookies } from "next/dist/server/web/spec-extension/cookies";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { SessionListQueryState } from "@/features/sessions/types";

import { loadSessionListPageData } from "./data";
import { SessionsCommandBar } from "./sessions-command-bar";
import {
  sessionListPreferencesCookieName,
  writeSessionListPreferences,
} from "./sessions-list-preferences";

const mocked = vi.hoisted(() => ({ navigate: vi.fn(), rpc: vi.fn() }));
vi.mock("next/headers", () => ({
  // The browser sends what it stored for the page; Next.js parses it.
  cookies: async () => new RequestCookies(new Headers({ cookie: document.cookie })),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocked.navigate,
    refresh: mocked.navigate,
    replace: mocked.navigate,
  }),
}));
vi.mock("@/features/workspaces/authenticated-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/workspaces/authenticated-context")>()),
  loadAuthenticatedWorkspaceContext: async (slug: string) => ({
    currentMember: { id: "member", is_active: true, kind: "human", role: "member" },
    supabase: { rpc: mocked.rpc },
    workspace: { id: "workspace", name: slug, slug },
  }),
}));
vi.mock("@/features/workspaces/workspace-layout-data", () => ({
  loadWorkspaceOnboardingRow: async () => null,
}));

const factories = [{ id: "factory", name: "Factory" }];
const scopes = ["active", "archived", "all"] as const;
const sorts = ["updated", "oldest", "number"] as const;
const stages = fc.constantFrom(null, "plan", "build", "review-2");

beforeEach(() => {
  mocked.rpc.mockReset().mockResolvedValue({ data: { sessions: [] }, error: null });
  mocked.navigate.mockReset();
});

describe("returning to the Sessions list", () => {
  // Fix: 734d4fbb (#461)
  it("queries once, already with the saved scope, sort and stage, and the page navigates nowhere on mount, unless the address itself names a filter, a factory or a page", async () => {
    const search = fc.record(
      {
        create: fc.constant("1"),
        cursor: fc.constant("page-2"),
        factory: fc.constant("factory"),
        q: fc.constantFrom("auth", "#42"),
        scope: fc.constantFrom(...scopes),
        sort: fc.constantFrom(...sorts),
        stage: fc.constantFrom("plan", "build"),
        status: fc.constantFrom("failed", "approved"),
      },
      { requiredKeys: [] },
    );
    await fc.assert(
      fc
        .asyncProperty(
          fc.record({
            scope: fc.constantFrom(...scopes),
            sort: fc.constantFrom(...sorts),
            stageSlug: stages,
          }),
          fc.oneof(fc.record({ q: fc.constantFrom("auth", "#42") }, { requiredKeys: [] }), search),
          fc.constantFrom("acme", "acme-2"),
          async (saved, address: Record<string, string>, workspace) => {
            mocked.rpc.mockClear();
            mocked.navigate.mockClear();
            window.localStorage.clear();
            const base = `/w/${workspace}/sessions`;
            window.history.replaceState(null, "", `${base}?${new URLSearchParams(address)}`);
            document.cookie = `${sessionListPreferencesCookieName(workspace)}=; Path=/w/${workspace}; Max-Age=0`;
            writeSessionListPreferences(workspace, saved);

            const named = Object.keys(address).some((key) => key !== "create" && key !== "q");
            const expected = named
              ? {
                  scope: address.scope ?? "active",
                  sort: address.sort ?? "updated",
                  stage: address.stage,
                  status: address.status,
                }
              : {
                  scope: saved.scope,
                  sort: saved.sort,
                  stage: saved.stageSlug ?? undefined,
                  status: undefined,
                };
            const data = await loadSessionListPageData(workspace, address, factories);
            render(
              <OverlayProvider>
                <SessionsCommandBar
                  queryState={data.queryState}
                  scopeFacets={data.scopeFacets}
                  stageFacets={data.stageFacets}
                  workspaceSlug={workspace}
                />
              </OverlayProvider>,
            );
            expect(
              mocked.rpc.mock.calls.map(([, args]) => ({
                scope: args.session_scope,
                sort: args.sort_key,
                stage: args.stage_filter_slug,
                status: args.status_filter,
              })),
            ).toEqual([expected]);
            expect(mocked.navigate).not.toHaveBeenCalled();
          },
        )
        .afterEach(cleanup),
      { numRuns: 60 },
    );
  });
});

describe("the cursor of the Sessions list", () => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const position = fc.record({
    id: fc.uuid(),
    number: fc.integer({ max: 9999, min: 1 }),
    updatedAt: fc
      .date({ max: new Date("2030-01-01"), min: new Date("2020-01-01"), noInvalidDate: true })
      .map((date) => date.toISOString()),
  });

  // Fix: 5b549d13 (#834)
  it("stays in the page's query state exactly when it names a position for the current sort, and is otherwise neither queried nor kept", async () => {
    const cursor = fc.oneof(
      position.chain((at) =>
        fc.constantFrom(...sorts).map((sort) => ({ at, raw: encode({ ...at, sort }), sort })),
      ),
      fc
        .oneof(
          fc.string({ maxLength: 20 }),
          fc.jsonValue({ maxDepth: 1 }).map(encode),
          position.map(({ id }) => encode({ id, sort: "updated" })),
          position.map((at) => encode({ ...at, sort: "updated" }).slice(0, -9)),
          // Values that the database would refuse to read as its own column types.
          fc
            .tuple(
              position,
              fc.constantFrom(
                { id: "x" },
                { id: "" },
                { updatedAt: "yesterday" },
                { updatedAt: "2026-13-45T99:00:00Z" },
                { number: 1.5 },
                { number: 2 ** 31 },
                { number: -(2 ** 32) },
              ),
            )
            .map(([at, broken]) => encode({ ...at, ...broken, sort: "updated" })),
        )
        .map((raw) => ({ at: null, raw, sort: null })),
    );
    await fc.assert(
      fc.asyncProperty(cursor, fc.constantFrom(...sorts), async ({ at, raw, sort }, current) => {
        mocked.rpc.mockClear();
        const { queryState }: { queryState: SessionListQueryState } = await loadSessionListPageData(
          "acme",
          { cursor: raw, sort: current },
          factories,
        );
        const usable = at !== null && sort === current;
        expect(queryState.cursor).toBe(usable ? raw : null);
        expect(mocked.rpc.mock.calls.map(([, args]) => args.cursor_id)).toEqual([
          usable ? at.id : undefined,
        ]);
      }),
      { numRuns: 200 },
    );
  });
});
