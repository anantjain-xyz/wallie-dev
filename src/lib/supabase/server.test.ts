import { describe, expect, it, vi } from "vitest";

const mockCreateServerClient = vi.hoisted(() => vi.fn(() => ({ client: "server" })));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mockCreateServerClient,
}));

import { createSupabaseServerClient } from "@/lib/supabase/server";

const publicSupabaseEnv = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
};

describe("supabase server helpers", () => {
  it("passes the resolved public config and cookie adapter to Supabase", async () => {
    const cookieStore = {
      getAll: () => [{ name: "sb", value: "token" }],
      set: vi.fn(),
      delete: vi.fn(),
    };

    const client = await createSupabaseServerClient(publicSupabaseEnv, cookieStore);

    expect(mockCreateServerClient).toHaveBeenCalledWith(
      "https://example.supabase.co",
      "publishable-key",
      {
        cookieOptions: { secure: false },
        cookies: {
          getAll: expect.any(Function),
          setAll: expect.any(Function),
        },
      },
    );
    expect(client).toEqual({ client: "server" });
  });
});
