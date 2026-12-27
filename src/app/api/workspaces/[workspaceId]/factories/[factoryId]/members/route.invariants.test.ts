import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ access: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));

import { DELETE, POST } from "./route";

const id = (value: number) => `59000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const [workspaceId, factoryId, memberId] = [id(1), id(2), id(3)];
const ARCHIVED = "P0011";
const LAST_MANAGER = "23514";

async function refuse(method: "DELETE" | "POST", error: { code: string; message: string }) {
  mocked.admin.mockReturnValue({
    rpc: () => ({ single: async () => ({ data: null, error }) }),
  });
  const response = await (method === "POST" ? POST : DELETE)(
    new Request("http://localhost/members", {
      body: JSON.stringify(method === "POST" ? { memberId, role: "member" } : { memberId }),
      method,
    }),
    { params: Promise.resolve({ factoryId, workspaceId }) },
  );
  const body = (await response.json()) as { error: string };
  return { error: body.error, status: response.status };
}

beforeEach(() => {
  mocked.access.mockResolvedValue({
    context: { user: { id: id(4) }, workspace: { id: workspaceId } },
    ok: true,
  });
});

describe("factory membership refusals", () => {
  // Fix: 7781c717 (#926)
  it("explains an archived factory and a last manager the same way when saving and when removing, and gives every other failure the generic text", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constantFrom("42501", "P0002", "PT409", "22023", "23505", "XX000", "40001"),
          fc.stringMatching(/^[0-9A-Z]{5}$/),
        ),
        fc.string().map((text) => `row secret_${text}`),
        async (otherCode, message) => {
          fc.pre(otherCode !== ARCHIVED && otherCode !== LAST_MANAGER);
          const answer = async (code: string) => ({
            remove: await refuse("DELETE", { code, message }),
            save: await refuse("POST", { code, message }),
          });
          const generic = await answer("XX000");
          const archived = await answer(ARCHIVED);
          const lastManager = await answer(LAST_MANAGER);
          const other = await answer(otherCode);

          expect(archived.save).toEqual(archived.remove);
          expect(lastManager.save).toEqual(lastManager.remove);
          expect(archived.save.status).toBe(409);
          expect(lastManager.save.status).toBe(422);
          expect(archived.save.error).not.toBe(lastManager.save.error);
          expect(lastManager.save.error).toMatch(/Assign another factory manager/);
          for (const method of ["remove", "save"] as const) {
            expect(archived[method].error).not.toBe(generic[method].error);
            expect(lastManager[method].error).not.toBe(generic[method].error);
            expect(other[method].error).toBe(generic[method].error);
          }
          expect(other.save.status).toBe(other.remove.status);
          expect(JSON.stringify([generic, archived, lastManager, other])).not.toContain("secret_");
        },
      ),
    );
  });
});
