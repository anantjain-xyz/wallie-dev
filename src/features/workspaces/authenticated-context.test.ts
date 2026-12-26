import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  getWorkspace: vi.fn(),
  verifyIdentity: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound, redirect: mocks.redirect }));
vi.mock("@/lib/auth", async (load) => ({
  ...(await load<typeof import("@/lib/auth")>()),
  getWorkspaceBySlugForUser: mocks.getWorkspace,
}));
vi.mock("@/lib/supabase/auth", () => ({ verifySupabaseAuthIdentity: mocks.verifyIdentity }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));

import { loadAuthenticatedWorkspaceContext } from "./authenticated-context";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspace.mockResolvedValue(null);
  mocks.verifyIdentity.mockResolvedValue({ identity: null });
  mocks.headers.mockResolvedValue(new Headers());
});

it("does not derive a different workspace destination when request metadata is absent", async () => {
  await expect(loadAuthenticatedWorkspaceContext("acme")).rejects.toThrow(
    "redirect:/login?next=%2Fw%2Facme",
  );
});

it.each(["missing", "private"])("uses neutral recovery for a %s workspace", async (slug) => {
  mocks.verifyIdentity.mockResolvedValue({ identity: { id: "member" } });
  await expect(loadAuthenticatedWorkspaceContext(slug)).rejects.toThrow("not-found");
  expect(mocks.getWorkspace).toHaveBeenCalledExactlyOnceWith({}, slug, "member");
  expect(mocks.redirect).not.toHaveBeenCalled();
});
