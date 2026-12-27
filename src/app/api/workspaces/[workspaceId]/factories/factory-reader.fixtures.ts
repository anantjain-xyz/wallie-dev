import { createClient } from "@supabase/supabase-js";
import { expect } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

/** A signed-in client that may only look up this factory in this workspace. */
export function factoryReader(workspaceId: string, factoryId: string, visible = true) {
  return createClient<Database>("https://factory.test", "reader", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        expect(url.pathname).toBe("/rest/v1/factories");
        expect(url.searchParams.get("workspace_id")).toBe(`eq.${workspaceId}`);
        expect(url.searchParams.get("id")).toBe(`eq.${factoryId}`);
        return Response.json(visible ? { id: factoryId } : null);
      },
    },
  });
}
