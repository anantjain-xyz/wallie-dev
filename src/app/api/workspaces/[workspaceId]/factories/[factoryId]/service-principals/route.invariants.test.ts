import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ access: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));

import { POST } from "./route";

const id = (value: number) => `59100000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const [workspaceId, factoryId] = [id(1), id(2)];
/** The text create_service_principal raises for a used slug. */
const SLUG_TAKEN = "A service principal already uses this slug in the factory.";

async function refuse(error: { code: string; message: string }) {
  mocked.admin.mockReturnValue({
    rpc: () => ({ select: () => ({ single: async () => ({ data: null, error }) }) }),
  });
  const response = await POST(
    new Request("http://localhost/service-principals", {
      body: JSON.stringify({ name: "Release runner", slug: "release-runner" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
    { params: Promise.resolve({ factoryId, workspaceId }) },
  );
  const body = (await response.json()) as { code?: string; error: string };
  return { body, status: response.status };
}

beforeEach(() => {
  const factory = {
    eq: () => factory,
    maybeSingle: async () => ({ data: { id: factoryId }, error: null }),
    select: () => factory,
  };
  mocked.access.mockResolvedValue({
    context: { supabase: { from: () => factory }, user: { id: id(3) } },
    ok: true,
  });
});

describe("creating a service principal", () => {
  // Fix: 1dc0e119 (#931)
  it("names the reason for a used identifier and for an archived factory, and names neither for any other failure", async () => {
    const message = fc.oneof(
      fc.constantFrom(
        SLUG_TAKEN,
        SLUG_TAKEN.toLowerCase(),
        `${SLUG_TAKEN} `,
        "Factory is archived.",
      ),
      fc.string(),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constantFrom("PT409", "P0011"),
          fc.constantFrom("23505", "42501", "P0002", "22023", "XX000"),
        ),
        message,
        async (code, text) => {
          const { body, status } = await refuse({ code, message: text });
          expect(status).toBeGreaterThanOrEqual(400);
          expect(body.code).toBe(
            code === "P0011"
              ? "factory_archived"
              : code === "PT409" && text === SLUG_TAKEN
                ? "identifier_taken"
                : undefined,
          );
        },
      ),
      {
        examples: [
          ["PT409", SLUG_TAKEN],
          ["PT409", "Factory access is changing."],
          ["P0011", "Factory is archived."],
        ],
      },
    );
  });
});
