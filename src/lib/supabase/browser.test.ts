import { afterEach, describe, expect, it, vi } from "vitest";

const mockCreateBrowserClient = vi.hoisted(() => vi.fn(() => ({ client: "browser" })));

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: mockCreateBrowserClient,
}));

import { createSupabaseBrowserClient } from "@/lib/supabase/browser";

describe("createSupabaseBrowserClient", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("passes the resolved public config to Supabase", () => {
    const client = createSupabaseBrowserClient({
      publishableKey: "publishable-key",
      url: "https://example.supabase.co",
    });

    expect(mockCreateBrowserClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "publishable-key",
      { cookieOptions: { secure: false } },
    );
    expect(client).toEqual({ client: "browser" });
  });

  it("does not fall back to build-time environment variables when config is missing", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://build.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "build-key");

    expect(() => createSupabaseBrowserClient(null)).toThrow(
      "Supabase public configuration is missing",
    );
    expect(mockCreateBrowserClient).not.toHaveBeenCalled();
  });
});
