import { describe, expect, it, vi } from "vitest";

import { removePersonalCredential } from "@/lib/agent-credentials/remove-personal";

const generation = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";

describe("removing a personal credential", () => {
  it.each([
    [undefined, 428],
    ["*", 400],
    [generation, 400],
  ] as const)(
    "does not run a deletion without exactly one strong credential tag (%s)",
    async (header, code) => {
      const from = vi.fn();
      const response = await removePersonalCredential(
        { from } as never,
        userId,
        { table: "user_cursor_credentials" },
        new Request("http://localhost", { headers: header ? { "If-Match": header } : {} }),
      );
      expect(response.status).toBe(code);
      expect(from).not.toHaveBeenCalled();
    },
  );

  it("requires the owner and exact stored generation on the DELETE statement", async () => {
    const query = {
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    const remove = vi.fn().mockReturnValue(query);
    const from = vi.fn().mockReturnValue({ delete: remove });
    const response = await removePersonalCredential(
      { from } as never,
      userId,
      { table: "user_cursor_credentials" },
      new Request("http://localhost", { headers: { "If-Match": `"${generation}"` } }),
    );
    expect(response.status).toBe(412);
    expect(from).toHaveBeenCalledExactlyOnceWith("user_cursor_credentials");
    expect(remove).toHaveBeenCalledOnce();
    expect(query.eq.mock.calls).toEqual([
      ["user_id", userId],
      ["credential_generation", generation],
    ]);
    expect(query.select).toHaveBeenCalledExactlyOnceWith("user_id");
  });

  it("rejects a Codex generation without the confirmed version", async () => {
    const from = vi.fn();
    const response = await removePersonalCredential(
      { from } as never,
      userId,
      { table: "user_codex_credentials" },
      new Request("http://localhost", { headers: { "If-Match": `"${generation}"` } }),
    );
    expect(response.status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });
});
