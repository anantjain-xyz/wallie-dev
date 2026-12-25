import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocks = vi.hoisted(() => ({ client: vi.fn(), verifyIdentity: vi.fn() }));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/lib/supabase/auth", async (load) => ({
  ...(await load<typeof import("@/lib/supabase/auth")>()),
  verifySupabaseAuthIdentity: mocks.verifyIdentity,
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.client }));

import { loadAuthenticatedWorkspaceContext } from "./authenticated-context";

beforeEach(() => {
  mocks.verifyIdentity.mockResolvedValue({ identity: { id: "user" } });
});

/** PostgREST under RLS: only the workspaces this person belongs to are visible. */
function clientFor(slugs: string[]) {
  return createClient<Database>("http://localhost:9999", "test-key", {
    global: {
      fetch: async (input: string | Request | URL) => {
        const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
        if (pathname !== "/rest/v1/workspaces") throw new Error(`Unexpected read ${pathname}`);
        const wanted = searchParams.get("slug")?.replace(/^eq\./, "");
        return Response.json(
          slugs
            .filter((slug) => wanted === undefined || slug === wanted)
            .slice(0, Number(searchParams.get("limit") ?? slugs.length))
            .map((slug) => ({
              avatar_path: null,
              current_member: [{ id: "member", is_active: true, kind: "human", role: "member" }],
              deletion_requested_at: null,
              id: `id-${slug}`,
              name: slug,
              slug,
            })),
        );
      },
    },
  });
}

const slug = fc.stringMatching(/^[a-z]{1,3}$/);

// Fix: 75b009e3 (#816)
it("answers not found for a workspace the signed-in person cannot open, whichever other workspaces they have, and opens it otherwise", async () => {
  await fc.assert(
    fc.asyncProperty(
      slug,
      fc.oneof(fc.constant<string[]>([]), fc.uniqueArray(slug, { maxLength: 4 })),
      async (requested, memberships) => {
        mocks.client.mockResolvedValue(clientFor(memberships));
        const outcome = await loadAuthenticatedWorkspaceContext(requested).then(
          ({ workspace }) => workspace.slug,
          (error: Error) => error.message,
        );
        expect(outcome).toBe(memberships.includes(requested) ? requested : "not-found");
      },
    ),
    {
      examples: [
        ["acme", []],
        ["acme", ["acme"]],
      ],
      numRuns: 100,
    },
  );
});
