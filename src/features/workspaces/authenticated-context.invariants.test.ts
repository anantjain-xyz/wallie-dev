import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_SEARCH_RESUME_PARAM } from "@/lib/workspace-list-return-path";
import { WORKSPACE_RETURN_HEADER } from "@/lib/workspace-return-path";

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  verifyIdentity: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: mocks.redirect }));
vi.mock("@/lib/supabase/auth", async (load) => ({
  ...(await load<typeof import("@/lib/supabase/auth")>()),
  verifySupabaseAuthIdentity: mocks.verifyIdentity,
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));

import { proxy } from "@/proxy";

import { loadAuthenticatedWorkspaceContext } from "./authenticated-context";

const origin = "https://app.example.test";

/** The page a signed-out visitor returns to after signing in, or an error if no login is asked for. */
async function nextAfterLogin(visited: string, slug: string, headers?: Record<string, string>) {
  const response = await proxy(new NextRequest(new URL(visited, origin), { headers }));
  const forwarded = response.headers.get(`x-middleware-request-${WORKSPACE_RETURN_HEADER}`);
  mocks.headers.mockResolvedValue(
    new Headers(forwarded === null ? {} : { [WORKSPACE_RETURN_HEADER]: forwarded }),
  );
  await expect(loadAuthenticatedWorkspaceContext(slug)).rejects.toThrow("redirect:");
  const login = new URL(mocks.redirect.mock.lastCall![0], origin);
  expect(login.pathname).toBe("/login");
  return new URL(login.searchParams.get("next")!, origin);
}

const text = fc.oneof(
  fc.constantFrom("all", "a b", "x&y=1", "é", "../..", "https://evil.test"),
  fc.stringMatching(/^[a-zA-Z0-9 +&=%#/?.-]{1,12}$/),
);
const id = fc.uuid();
type Params = [string, string][];
type List = { path: string; supported: Params };
/** `returnTo` is the list a session page links back to. */
type Page = List & { returnTo?: List | null };

const optional = (params: Record<string, fc.Arbitrary<string>>): fc.Arbitrary<Params> =>
  fc
    .record(params, { requiredKeys: [], noNullPrototype: true })
    .map((chosen) => Object.entries(chosen) as Params);
const listParams = {
  factory: text,
  scope: fc.constantFrom("active", "archived", "all"),
  stage: text,
  sort: fc.constantFrom("updated", "oldest"),
  status: fc.constantFrom("awaiting_review", "in_progress", "approved", "rejected", "failed"),
  cursor: text,
};
const inboxParams = {
  factory: text,
  kind: fc.constantFrom("review", "clarification"),
  cursor: text,
};
const reviewParams = {
  artifactStage: fc.constantFrom("plan", "build"),
  artifactId: id,
  artifactVersion: fc.integer({ min: 1, max: 99 }).map(String),
  reviewStageId: id,
  reviewRevision: fc.nat({ max: 99 }).map(String),
  clarificationId: id,
};
const browseList: fc.Arbitrary<List> = fc.oneof(
  optional(listParams).map((supported) => ({ path: "/sessions", supported })),
  optional(inboxParams).map((supported) => ({ path: "/inbox", supported })),
);
const page: fc.Arbitrary<Page> = fc.oneof(
  browseList,
  fc
    .tuple(fc.integer({ min: 1, max: 9_999 }), optional(reviewParams), fc.option(browseList))
    .map(([number, supported, returnTo]) => ({
      path: `/sessions/${number}`,
      supported,
      returnTo,
    })),
  fc
    .tuple(
      fc.constantFrom("", "/runs", "/analytics", "/settings", "/agents", "/benchmarks/a-b/c"),
      optional({ factory: text }),
    )
    .map(([path, supported]) => ({ path, supported })),
);
const slug = fc.stringMatching(/^[a-z0-9]{1,8}(-[a-z0-9]{1,4})?$/);
const search = fc.stringMatching(/^private [a-z]{1,8}$/);
const sorted = (params: Iterable<[string, string]>) =>
  [...params].map(([key, value]) => `${key}=${value}`).sort();

function addressOf(workspace: string, { path, supported }: List) {
  const url = new URL(`/w/${workspace}${path}`, origin);
  for (const [key, value] of supported) url.searchParams.append(key, value);
  return url;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
  mocks.verifyIdentity.mockResolvedValue({ identity: null });
});

afterEach(() => vi.unstubAllEnvs());

describe("signing in from a workspace page", () => {
  // Fix: 75b009e3 (#816)
  it("returns to the visited page with its supported parameters and never the free-text search", async () => {
    await fc.assert(
      fc.asyncProperty(
        slug,
        page,
        fc.option(search),
        fc.option(text),
        async (workspace, { path, supported, returnTo }, phrase, unknown) => {
          const visited = addressOf(workspace, { path, supported });
          if (phrase !== null) visited.searchParams.append("q", phrase);
          if (unknown !== null) visited.searchParams.append("utm", unknown);
          if (returnTo) {
            const list = addressOf(workspace, returnTo);
            if (phrase !== null) list.searchParams.append("q", phrase);
            visited.searchParams.append("returnTo", list.pathname + list.search);
          }

          const next = await nextAfterLogin(visited.href, workspace);
          // A Sessions search comes back through a random marker, not through the address.
          next.searchParams.delete(SESSION_SEARCH_RESUME_PARAM);
          const back = next.searchParams.get("returnTo");
          expect(back === null).toBe(!returnTo);
          if (back !== null && returnTo) {
            const list = new URL(back, origin);
            list.searchParams.delete(SESSION_SEARCH_RESUME_PARAM);
            expect(list.origin + list.pathname).toBe(`${origin}/w/${workspace}${returnTo.path}`);
            expect(sorted(list.searchParams)).toEqual(sorted(returnTo.supported));
          }
          next.searchParams.delete("returnTo");
          expect(next.origin + next.pathname).toBe(visited.origin + visited.pathname);
          expect(sorted(next.searchParams)).toEqual(sorted(supported));
          expect(`${next.search} ${back}`).not.toContain("private");
        },
      ),
      { examples: [["acme", { path: "/runs", supported: [] }, null, null]], numRuns: 300 },
    );
  });

  // Fix: 75b009e3 (#816)
  it("returns to the root of the requested workspace when the request names another workspace's page", async () => {
    await fc.assert(
      fc.asyncProperty(slug, slug, page, async (requested, other, { path }) => {
        fc.pre(requested !== other);
        const next = await nextAfterLogin("/docs", requested, {
          [WORKSPACE_RETURN_HEADER]: `/w/${other}${path}`,
        });
        expect(next.href).toBe(`${origin}/w/${requested}`);
        const crossed = await nextAfterLogin(`/w/${other}${path}`, requested);
        expect(crossed.href).toBe(`${origin}/w/${requested}`);
      }),
    );
  });
});
