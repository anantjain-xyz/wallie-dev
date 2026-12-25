import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import { encryptSecretValue } from "@/lib/secrets/crypto";
import type { Database } from "@/lib/supabase/database.types";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: vi.fn() }));
vi.mock("@/features/github/service", () => ({ createGitHubApp: vi.fn() }));

import { applyConnectorSetup, connectorSetupErrorResponse } from "./setup";

const id = (suffix: number) => `68200000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const organization = { id: id(8), name: "Shared organization" };
const scope = { p_workspace_id: id(1), p_factory_id: id(2), p_actor_user_id: id(3) };

/** The database rule that shared_connector_installation_invariants.sql proves for the real function. */
function database(heldElsewhere: boolean, generation: number) {
  const secret = {
    id: id(10),
    material_revision: 5,
    encrypted_value: encryptSecretValue("synthetic-linear-key"),
  };
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: secret, error: null }),
  };
  return {
    from: () => query,
    rpc: async (_name: string, args: Record<string, unknown>) =>
      heldElsewhere && args.p_linear_admin_verified !== true
        ? { data: null, error: { code: "PT403", message: "Another workspace uses it." } }
        : { data: [{ installation_id: id(4), generation: generation + 1 }], error: null },
  } as unknown as SupabaseClient<Database>;
}

afterEach(() => vi.unstubAllGlobals());

// Fix: 53236135 (#1282)
it("connects a Linear organization unless another workspace holds it and this workspace's key is not an administrator's", async () => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "fixture-only-local-encryption-key");
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.nat({ max: 50 }),
      async (heldElsewhere, admin, generation) => {
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => Response.json({ data: { organization, viewer: { admin } } })),
        );
        const outcome = await applyConnectorSetup(database(heldElsewhere, generation), scope, {
          action: "connect",
          provider: "linear",
          expectedGeneration: generation,
          expectedTenantId: organization.id,
        }).then(
          () => "connected",
          async (error: unknown) => {
            const body: unknown = await connectorSetupErrorResponse(error).json();
            return (body as { code?: string }).code ?? "failed";
          },
        );
        expect(outcome).toBe(heldElsewhere && !admin ? "linear_admin_required" : "connected");
      },
    ),
    {
      numRuns: 60,
      examples: [
        [true, true, 0],
        [true, false, 0],
      ],
    },
  );
});
