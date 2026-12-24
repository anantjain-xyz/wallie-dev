import fc from "fast-check";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: async () => ({ id: "user", email: "member@example.test" }),
}));

import { GET } from "./route";

// Every error_code accept_workspace_invitation returns, then answers it should never give.
const refusals = [
  "already_accepted",
  "auth_required",
  "email_mismatch",
  "email_required",
  "expired",
  "invalid_invitation",
  "revoked",
  "workspace_not_found",
].map((error_code) => ({ ok: false, error_code }));
const malformed = [null, {}, { ok: false }, { ok: false, error_code: null }];

describe("GET /invite/[token] refused", () => {
  // Fix: a6642d04 (#432)
  it("offers the account switch if and only if the invitation is for a different email", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/),
        fc.string(),
        async (token, code) => {
          for (const data of [...refusals, ...malformed, { ok: false, error_code: code }]) {
            mocks.rpc.mockResolvedValue({ data, error: null });
            const response = await GET(
              new NextRequest(`https://wallie.example.test/invite/${token}`),
              {
                params: Promise.resolve({ token }),
              },
            );
            const html = await response.text();
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(html.includes('action="/auth/signout"'), JSON.stringify(data)).toBe(
              data !== null && "error_code" in data && data.error_code === "email_mismatch",
            );
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
