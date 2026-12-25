import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { selectFactory } from "@/lib/factory-definitions/storage";
import type { Database } from "@/lib/supabase/database.types";

const workspaces = ["0a000000-0000-4000-8000-000000000001", "0a000000-0000-4000-8000-000000000002"];
const factoryId = (index: number) =>
  `0b000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;

const factories = fc
  .array(
    fc.record({
      workspace: fc.constantFrom(0, 1),
      status: fc.constantFrom("active", "archived"),
    }),
    { minLength: 1, maxLength: 6 },
  )
  .map((entries) =>
    entries.map(({ workspace, status }, index) => ({
      id: factoryId(index),
      workspace_id: workspaces[workspace],
      name: `Factory ${index}`,
      status,
      // The first factory of a workspace is its default one.
      is_default: entries.findIndex((entry) => entry.workspace === workspace) === index,
    })),
  );

// Answers PostgREST reads of the factories table by applying the equality filters it was sent.
function clientFor(rows: Record<string, unknown>[]) {
  return createClient<Database>("https://factories.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const { pathname, searchParams } = new URL(String(input));
        if (!pathname.endsWith("/factories")) throw new Error(`Unexpected read of ${pathname}`);
        const filters = [...searchParams].filter(([name]) => name !== "select");
        return Response.json(
          rows.filter((row) => filters.every(([name, value]) => value === `eq.${row[name]}`)),
        );
      },
    },
  });
}

describe("factory selection for definition work", () => {
  // Fix: 5b1848f8 (#670)
  it("finds the requested or default factory of the workspace only while it is active", async () => {
    await fc.assert(
      fc.asyncProperty(factories, async (rows) => {
        const client = clientFor(rows);
        for (const workspaceId of workspaces) {
          for (const requested of [undefined, ...rows.map((row) => row.id), factoryId(99)]) {
            const { data, error } = await selectFactory(client, workspaceId, requested);
            const target = rows.find(
              (row) =>
                row.workspace_id === workspaceId &&
                (requested === undefined ? row.is_default : row.id === requested),
            );
            expect(error).toBeNull();
            expect(data?.id ?? null).toBe(target?.status === "active" ? target.id : null);
          }
        }
      }),
    );
  });
});
