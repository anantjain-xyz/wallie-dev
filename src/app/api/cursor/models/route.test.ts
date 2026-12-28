import { expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ credential: vi.fn() }));
vi.mock("@cursor/sdk", () => ({
  AuthenticationError: class extends Error {},
  Cursor: { models: { list: async () => Promise.reject(new Error("private provider text")) } },
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/cursor/tokens", async (original) => ({
  ...(await original<typeof import("@/lib/cursor/tokens")>()),
  getCursorCredentialForUser: mocked.credential,
}));

import { CursorNotConnectedError } from "@/lib/cursor/tokens";

import { GET } from "./route";

it("logs a failed model list and answers with a fixed sentence", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocked.credential.mockResolvedValueOnce({ generation: "1", secret: "synthetic" });
  const response = await GET();
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    error: "Couldn’t load the Cursor models. Try again.",
  });
  expect(log).toHaveBeenCalledOnce();
  log.mockRestore();
});

it("keeps the reason when Cursor is not connected", async () => {
  mocked.credential.mockRejectedValueOnce(new CursorNotConnectedError("Reconnect Cursor."));
  const response = await GET();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "Reconnect Cursor." });
});
