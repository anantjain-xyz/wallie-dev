import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const { getSupabaseUserOrNull } = vi.hoisted(() => ({ getSupabaseUserOrNull: vi.fn() }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));

import RecoveryPage from "./page";

beforeEach(() => {
  getSupabaseUserOrNull.mockReset();
});

it("puts account switching before secondary help for a link", async () => {
  getSupabaseUserOrNull.mockResolvedValue({ id: "fixture-user" });
  const html = renderToStaticMarkup(await RecoveryPage({ searchParams: Promise.resolve({}) }));
  expect(html).toContain("Can’t open a Wallie link?");
  expect(html).toContain('action="/auth/signout" method="post"');
  expect(html).toContain('name="switchAccount" value="1"');
  expect(html).toContain("Sign out and switch accounts");
  expect(html.indexOf("Sign out and switch accounts")).toBeLessThan(
    html.indexOf("Ask the person who shared the link"),
  );
  expect(html).not.toContain('role="alert"');
  expect(html).toContain("Don’t forward invitation links.");
});

it("offers sign-in instead of sign-out when no account is signed in", async () => {
  getSupabaseUserOrNull.mockResolvedValue(null);
  const html = renderToStaticMarkup(await RecoveryPage({ searchParams: Promise.resolve({}) }));
  expect(html).toMatch(/href="\/login">Sign in to Wallie/);
  expect(html).not.toContain('action="/auth/signout"');
});

it("keeps neutral link help and offers only a local switch when the auth lookup fails", async () => {
  getSupabaseUserOrNull.mockRejectedValue(new Error("private service details"));
  const html = renderToStaticMarkup(await RecoveryPage({ searchParams: Promise.resolve({}) }));
  expect(html).toContain("Can’t open a Wallie link?");
  expect(html).toContain("If you’re signed in with the wrong email");
  expect(html).toContain("Sign out and switch accounts");
  expect(html).toContain('name="switchAccount" value="1"');
  expect(html).not.toContain("private service details");
});

it.each(["/invite/fixture%2Btoken", "/oauth/authorize?client_id=synthetic%2Bapp"])(
  "keeps the validated continuation %s and local scope on a failed switch",
  async (next) => {
    const html = renderToStaticMarkup(
      await RecoveryPage({
        searchParams: Promise.resolve({ signOut: "failed", switchAccount: "1", next }),
      }),
    );
    expect(html).toContain("Wallie couldn’t sign you out");
    expect(html).toMatch(/role="alert"[^>]*>You may still be signed in/);
    expect(html).toContain('action="/auth/signout" method="post"');
    expect(html).toContain('name="switchAccount" value="1"');
    expect(html).toContain(`name="next" value="${next}"`);
    expect(html).toContain("Try again to continue to the original link.");
    expect(html).toContain(">Try again</button>");
    expect(html).not.toContain('href="/login"');
    expect(html).not.toContain("Ask the person who shared the link");
    expect(getSupabaseUserOrNull).not.toHaveBeenCalled();
  },
);

it("drops an untrusted continuation without changing local retry scope", async () => {
  const html = renderToStaticMarkup(
    await RecoveryPage({
      searchParams: Promise.resolve({
        signOut: "failed",
        switchAccount: "1",
        next: "//elsewhere.example.test/invite/fixture",
      }),
    }),
  );
  expect(html).toContain('name="switchAccount" value="1"');
  expect(html).not.toContain('name="next"');
  expect(html).not.toContain("elsewhere.example.test");
});

it.each([{ scope: "0" }, { scope: undefined }, { scope: ["1", "0"] }])(
  "returns to Account without a POST or continuation when failed scope is $scope",
  async ({ scope }) => {
    const html = renderToStaticMarkup(
      await RecoveryPage({
        searchParams: Promise.resolve({
          signOut: "failed",
          switchAccount: scope,
          next: "/invite/fixture",
        }),
      }),
    );
    expect(html).toContain("Wallie couldn’t sign you out");
    expect(html).toContain("open Account to try again");
    expect(html).toMatch(/href="\/">Back to Wallie/);
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Try again</button>");
    expect(html).not.toContain("/invite/fixture");
    expect(getSupabaseUserOrNull).not.toHaveBeenCalled();
  },
);
