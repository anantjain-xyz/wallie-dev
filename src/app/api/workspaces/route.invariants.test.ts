import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/auth", () => ({ ensureProfileForUser: async () => undefined }));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: async () => ({ email: "a@b.co", id: "user-1", user_metadata: {} }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));

import { POST } from "./route";

const ADDRESS_TAKEN = "23505";

describe("POST /api/workspaces", () => {
  beforeEach(() => mocked.admin.mockReset());

  // Fix: ad54f2a7 (#1251)
  it("answers 409 and asks for another address exactly when the address was taken, and 500 for every other database error", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant(ADDRESS_TAKEN),
          // Neighbouring integrity errors, retryable errors and any other SQLSTATE.
          fc.constantFrom("23503", "23514", "23502", "40001", "40P01", "42501", "57014", "XX000"),
          fc.stringMatching(/^[0-9A-Z]{5}$/),
        ),
        fc.string().map((text) => `constraint secret_${text}`),
        async (code, message) => {
          mocked.admin.mockReturnValue({
            rpc: async () => ({ data: null, error: { code, message } }),
          });

          const response = await POST(
            new Request("http://localhost/api/workspaces", {
              body: JSON.stringify({ name: "Northwind", slug: "northwind" }),
              method: "POST",
            }),
          );

          expect(response.status).toBe(code === ADDRESS_TAKEN ? 409 : 500);
          const { error } = (await response.json()) as { error: string };
          expect(/address/.test(error)).toBe(code === ADDRESS_TAKEN);
          expect(error).not.toContain("secret_");
        },
      ),
      { examples: [[ADDRESS_TAKEN, "constraint secret_slug"]] },
    );
  });
});
