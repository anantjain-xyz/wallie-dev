import { describe, expect, it, vi } from "vitest";

const mockCreateClient = vi.hoisted(() => vi.fn(() => ({ client: "admin" })));

vi.mock("@supabase/supabase-js", () => ({
  createClient: mockCreateClient,
}));

import { createSupabaseAdminClient } from "@/lib/supabase/admin";

describe("createSupabaseAdminClient", () => {
  it("uses the secret key and disables browser auth persistence", () => {
    const client = createSupabaseAdminClient({
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SECRET_KEY: "secret-key",
    });

    expect(mockCreateClient).toHaveBeenCalledWith("https://example.supabase.co", "secret-key", {
      global: { fetch: expect.any(Function) },
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
    expect(client).toEqual({ client: "admin" });
  });
});
