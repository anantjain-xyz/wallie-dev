import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { PATCH } from "./route";

const uuid = (slot: number) => `762d57cd-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const workspaceId = uuid(1);
type Factory = { id: string; is_default: boolean; status: "active" | "archived" };

// The database's factory commands. As in Postgres, only archive_additional_factory protects the default
// (see supabase/tests/factory_lifecycle_invariants.sql).
function database(factories: Factory[]) {
  const refuse = (code: string) => Response.json({ code, message: "refused" }, { status: 400 });
  return createClient<Database>("https://factories.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const name = new URL(String(input)).pathname.replace("/rest/v1/rpc/", "");
        const { p_factory_id: id } = JSON.parse(String(init?.body)) as { p_factory_id: string };
        const factory = factories.find((candidate) => candidate.id === id);
        if (!factory) return refuse("P0002");
        if (name === "archive_additional_factory" && factory.is_default) return refuse("23514");
        const status = {
          archive_factory: "archived" as const,
          archive_additional_factory: "archived" as const,
          restore_factory: "active" as const,
        }[name];
        if (!status) throw new Error(`Unexpected command ${name}`);
        if (factory.status === status) return refuse("PT409");
        factory.status = status;
        return Response.json(factory);
      },
    },
  });
}

const commands = fc.array(
  fc.record({
    factory: fc.integer({ min: 0, max: 3 }),
    body: fc.oneof(
      fc.record(
        { action: fc.constant("archive"), reason: fc.constantFrom(null, "", "Product sunset") },
        { requiredKeys: ["action"] },
      ),
      fc.record({ action: fc.constant("restore") }),
    ),
  }),
  { minLength: 20, maxLength: 40 },
);

describe("factory lifecycle route", () => {
  // Fix: 762d57cd (#890)
  it("keeps the workspace default factory active through any archive and restore requests, and applies them to the others", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: true,
      context: { user: { id: uuid(2) } },
    });
    await fc.assert(
      fc.asyncProperty(commands, fc.integer({ min: 0, max: 3 }), async (requests, place) => {
        const factories = [0, 1, 2, 3].map((slot): Factory => {
          return { id: uuid(10 + slot), is_default: slot === place, status: "active" };
        });
        mocked.createSupabaseAdminClient.mockReturnValue(database(factories));
        for (const { factory: slot, body } of requests) {
          const before = factories.map(({ status }) => status);
          const target = factories[slot];
          const response = await PATCH(
            new Request("http://localhost/factory", {
              method: "PATCH",
              body: JSON.stringify(body),
            }),
            { params: Promise.resolve({ factoryId: target.id, workspaceId }) },
          );
          const asked = body.action === "archive" ? "archived" : "active";
          const protectedDefault = target.is_default && asked === "archived";
          expect(factories[place].status).toBe("active");
          expect(factories.map(({ status }) => status)).toEqual(
            before.map((status, index) => (index === slot && !protectedDefault ? asked : status)),
          );
          expect(response.status).toBe(protectedDefault ? 422 : before[slot] === asked ? 409 : 200);
        }
      }),
      { numRuns: 60 },
    );
  });
});
