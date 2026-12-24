import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (location: string) => {
    throw new Error(`redirect:${location}`);
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.client }));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: async () => ({ id: "user", email: "member@example.test" }),
}));

import LoginPage from "./page";

const origin = "https://wallie.example.test";
const home = "/w/home-workspace/wallie";

// Local paths already in the form the browser's URL parser gives them.
const word = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9_~.-]{0,11}$/);
const slug = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/);
const segment = fc
  .tuple(word, fc.string({ unit: "grapheme" }))
  .map(([start, rest]) => start + encodeURIComponent(rest));
const query = fc
  .array(fc.tuple(word, fc.string({ unit: "grapheme" })), { minLength: 1, maxLength: 4 })
  .map((pairs) => `?${new URLSearchParams(pairs)}`);
// Any other local path. Only the sessions area rewrites its query, so it has its own generator.
const localPath = fc
  .tuple(fc.array(segment, { minLength: 1, maxLength: 4 }), fc.option(query, { nil: "" }))
  .map(([segments, search]) => `/${segments.join("/")}${search}`)
  .filter((next) => !/^\/w\/[a-z0-9-]+\/sessions(?:[/?#]|$)/.test(next));
const sessionsNext = fc
  .tuple(slug, fc.constantFrom("/sessions", "/sessions/7", "/sessions/42"), query)
  .map(([workspace, page, search]) => ({ page: `/w/${workspace}${page}`, search }));
const outside = fc
  .tuple(
    fc.domain(),
    fc.constantFrom("https://", "http://", "//", "/\\", "/.//", "javascript:"),
    segment,
  )
  .map(([host, prefix, rest]) => `${prefix}${host}/${rest}`);
const safeNext = fc.oneof(
  localPath,
  segment.map((token) => `/invite/${token}`),
  query.map((search) => `/oauth/authorize${search}`),
  fc
    .tuple(slug, fc.constantFrom("", "/settings", "/runs", "/sessions/7", "/settings#members"))
    .map(([workspace, page]) => `/w/${workspace}${page}`),
  fc.tuple(slug, query).map(([workspace, search]) => `/w/${workspace}/settings${search}`),
);

async function visit(next: string | string[] | undefined) {
  return LoginPage({ searchParams: Promise.resolve({ next }) }).then(
    () => "rendered",
    (error: Error) => error.message,
  );
}

describe("/login for a signed-in user", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    const workspace = {
      id: "id",
      name: "Home",
      slug: "home-workspace",
      deletion_requested_at: null,
    };
    const maybeSingle = async () => ({ data: workspace, error: null });
    mocks.client.mockResolvedValue({
      rpc: async () => ({ error: null }),
      from: () => ({ select: () => ({ order: () => ({ limit: () => ({ maybeSingle }) }) }) }),
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  // Fix: 292fcf7e (#165)
  it("redirects to exactly the requested safe path, for a sessions link at least to its page, and to the home page only when there is none", async () => {
    await fc.assert(
      fc.asyncProperty(safeNext, async (next) => {
        expect(await visit(next)).toBe(`redirect:${next}`);
      }),
    );
    await fc.assert(
      fc.asyncProperty(sessionsNext, async ({ page, search }) => {
        expect((await visit(page + search)).split("?")[0]).toBe(`redirect:${page}`);
      }),
    );
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.constantFrom(undefined, "", "/"), outside), async (next) => {
        expect(await visit(next)).toBe(`redirect:${home}`);
      }),
    );
  });
});
