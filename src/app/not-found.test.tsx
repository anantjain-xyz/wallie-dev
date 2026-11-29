import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import { WORKSPACE_RETURN_HEADER } from "@/lib/workspace-return-path";

import NotFoundPage from "./not-found";

const mocks = vi.hoisted(() => ({ headers: vi.fn(), getSupabaseUserOrNull: vi.fn() }));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.getSupabaseUserOrNull }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));

const workspaceLink = "/w/mosslight/sessions?factory=all&scope=archived";

beforeEach(() => {
  mocks.getSupabaseUserOrNull.mockReset();
  mocks.headers.mockResolvedValue(new Headers({ [WORKSPACE_RETURN_HEADER]: workspaceLink }));
});

it("offers a neutral local switch and exact workspace return when auth is unavailable", async () => {
  mocks.getSupabaseUserOrNull.mockRejectedValue(new Error("private service details"));
  const html = renderToStaticMarkup(await NotFoundPage());
  expect(html).toContain("This page isn’t available");
  expect(html).toContain("Get help with this link");
  expect(html).toContain("Sign out and switch accounts");
  expect(html).toContain('name="switchAccount" value="1"');
  expect(html).toContain(
    'name="next" value="/w/mosslight/sessions?factory=all&amp;scope=archived"',
  );
  expect(html).not.toContain("private service details");
});

it("uses direct sign-in with the exact return when the viewer is known to be signed out", async () => {
  mocks.getSupabaseUserOrNull.mockResolvedValue(null);
  const html = renderToStaticMarkup(await NotFoundPage());
  expect(html).toContain("This page isn’t available");
  expect(html).toContain(`href="/login?next=${encodeURIComponent(workspaceLink)}"`);
  expect(html).not.toContain('action="/auth/signout"');
});

it("does not depend on auth when no validated workspace return exists", async () => {
  mocks.headers.mockResolvedValue(new Headers());
  expect(renderToStaticMarkup(await NotFoundPage())).toContain("Page not found");
  expect(mocks.getSupabaseUserOrNull).not.toHaveBeenCalled();
});
