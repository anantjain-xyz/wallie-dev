import { expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: mocked.from }),
}));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseAuthIdentityOrNull: async () => ({ id: "user-1" }),
}));

import { requireWorkspaceAccessById } from "./access";

function answerWith(error: { code: string; message: string }) {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: null, error }),
  };
  mocked.from.mockReturnValue(query);
}

it("answers not found for a workspace id that is not a UUID", async () => {
  answerWith({ code: "22P02", message: "invalid input syntax for type uuid" });
  await expect(requireWorkspaceAccessById("not-a-uuid")).resolves.toEqual({
    error: "Workspace not found.",
    ok: false,
    status: 404,
  });
});

it("still throws any other database error", async () => {
  answerWith({ code: "57014", message: "canceling statement due to statement timeout" });
  await expect(requireWorkspaceAccessById("not-a-uuid")).rejects.toMatchObject({ code: "57014" });
});
