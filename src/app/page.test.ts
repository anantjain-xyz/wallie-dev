import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  cookies: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  ensureProfileForUser: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
  resolveAuthenticatedHomePath: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: mocked.redirect,
}));

vi.mock("next/headers", () => ({
  cookies: mocked.cookies,
}));

vi.mock("@/lib/auth", () => ({
  ensureProfileForUser: mocked.ensureProfileForUser,
  resolveAuthenticatedHomePath: mocked.resolveAuthenticatedHomePath,
}));

vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import HomePage, { metadata } from "@/app/page";

describe("/ page", () => {
  beforeEach(() => {
    mocked.cookies.mockReset();
    mocked.createSupabaseServerClient.mockReset();
    mocked.ensureProfileForUser.mockReset();
    mocked.getSupabaseUserOrNull.mockReset();
    mocked.redirect.mockClear();
    mocked.resolveAuthenticatedHomePath.mockReset();

    mocked.cookies.mockResolvedValue({ getAll: vi.fn(() => []) });
    mocked.createSupabaseServerClient.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders the public landing page for logged-out visitors", async () => {
    const html = renderToStaticMarkup(await HomePage());

    expect(html).toContain('<h1 id="hero-title">Self-improving software factory</h1>');
    expect(html).toContain('href="/login?mode=signup"');
    expect(mocked.createSupabaseServerClient).not.toHaveBeenCalled();
    expect(mocked.redirect).not.toHaveBeenCalled();
  });

  it("renders the public landing page for stale auth cookies when Supabase env is missing", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    mocked.cookies.mockResolvedValue({
      getAll: vi.fn(() => [{ name: "sb-example-auth-token" }]),
    });

    const html = renderToStaticMarkup(await HomePage());

    expect(html).toContain("Self-improving software factory");
    expect(mocked.createSupabaseServerClient).not.toHaveBeenCalled();
    expect(mocked.redirect).not.toHaveBeenCalled();
  });

  it("falls back to the public tour when an auth cookie has no verified user", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    mocked.cookies.mockResolvedValue({
      getAll: vi.fn(() => [{ name: "sb-example-auth-token" }]),
    });
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);

    const html = renderToStaticMarkup(await HomePage());

    expect(html).toContain("Self-improving software factory");
    expect(mocked.getSupabaseUserOrNull).toHaveBeenCalledWith({});
    expect(mocked.ensureProfileForUser).not.toHaveBeenCalled();
    expect(mocked.redirect).not.toHaveBeenCalled();
  });

  it("uses the factory positioning for homepage metadata and shares", () => {
    const title = "Wallie — Self-improving software factory";
    const description =
      "Wallie is a self-improving software factory. Bring your own agent and sandbox, review each stage, and make every run improve the next.";

    expect(metadata).toMatchObject({
      title: { absolute: title },
      description,
      openGraph: { title, description },
      twitter: { title, description },
    });
  });

  it("keeps the authenticated workspace redirect", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    mocked.cookies.mockResolvedValue({
      getAll: vi.fn(() => [{ name: "sb-example-auth-token" }]),
    });
    const user = {
      email: "owner@example.com",
      id: "user-1",
      user_metadata: {},
    };
    mocked.getSupabaseUserOrNull.mockResolvedValue(user);
    mocked.resolveAuthenticatedHomePath.mockResolvedValue("/w/acme");

    await expect(HomePage()).rejects.toThrow("redirect:/w/acme");

    expect(mocked.ensureProfileForUser).toHaveBeenCalledWith({}, user);
  });

  it("runs ensureProfileForUser and resolveAuthenticatedHomePath concurrently before redirecting", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    mocked.cookies.mockResolvedValue({
      getAll: vi.fn(() => [{ name: "sb-example-auth-token" }]),
    });
    const user = {
      email: "owner@example.com",
      id: "user-1",
      user_metadata: {},
    };
    mocked.getSupabaseUserOrNull.mockResolvedValue(user);

    let resolveEnsureProfile!: () => void;
    let resolveHomePath!: (path: string) => void;
    let ensureSettled = false;
    let resolveInvokedWhileEnsurePending = false;

    mocked.ensureProfileForUser.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveEnsureProfile = () => {
            ensureSettled = true;
            resolve();
          };
        }),
    );
    mocked.resolveAuthenticatedHomePath.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveInvokedWhileEnsurePending = !ensureSettled;
          resolveHomePath = resolve;
        }),
    );

    const pagePromise = HomePage();

    await vi.waitFor(() => {
      expect(mocked.ensureProfileForUser).toHaveBeenCalledTimes(1);
      expect(mocked.resolveAuthenticatedHomePath).toHaveBeenCalledTimes(1);
    });

    expect(resolveInvokedWhileEnsurePending).toBe(true);
    expect(mocked.redirect).not.toHaveBeenCalled();

    resolveHomePath("/w/acme");
    await Promise.resolve();
    expect(mocked.redirect).not.toHaveBeenCalled();

    resolveEnsureProfile();
    await expect(pagePromise).rejects.toThrow("redirect:/w/acme");
    expect(mocked.ensureProfileForUser).toHaveBeenCalledWith({}, user);
    expect(mocked.resolveAuthenticatedHomePath).toHaveBeenCalledWith({});
  });
});
