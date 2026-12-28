import fc from "fast-check";
import { expect, it } from "vitest";

import { loadOAuthClientData } from "@/features/factory-governance/governance-oauth-data";

import { postgrestClient } from "../../../test/support/postgrest";

it("names the factory of every connection and offers every active factory with a usable grant, however many there are", async () => {
  const workspace_id = "workspace";
  const id = (kind: number, index: number) =>
    `${kind}1111111-1111-4111-8111-${String(index).padStart(12, "0")}`;
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.integer({ min: 1, max: 60 }), fc.constantFrom(1_000, 1_001, 1_500)),
      async (count) => {
        const factories = Array.from({ length: count }, (_, index) => ({
          id: id(1, index),
          name: `Factory ${String(index).padStart(5, "0")}`,
          status: "active",
          workspace_id,
        }));
        const last = factories.at(-1)!;
        const supabase = postgrestClient({
          factories,
          factory_execution_grants: factories.map((factory, index) => ({
            command_scopes: ["sessions:read"],
            expires_at: "2099-01-01T00:00:00Z",
            factory_id: factory.id,
            github_repository_id: id(2, 1),
            id: id(3, index),
            revoked_at: null,
            service_principals: { name: "Runner", slug: "runner" },
            version: 1,
            workspace_id,
          })),
          factory_oauth_clients: [
            { id: "client", name: "Release tools", revoked_at: null, workspace_id },
          ],
          factory_oauth_client_bindings: [
            { client_id: "client", factory_id: last.id, workspace_id },
          ],
          factory_oauth_grants: [
            { client_id: "client", id: "grant", revoked_at: null, workspace_id },
          ],
          factory_oauth_grant_bindings: [
            { factory_id: last.id, grant_id: "grant", scopes: ["sessions:read"], workspace_id },
          ],
        });

        const data = await loadOAuthClientData({ supabase, workspaceId: workspace_id }, {});

        expect(data.registered[0]!.factories).toEqual([last.name]);
        expect(data.connected[0]!.client?.name).toBe("Release tools");
        expect(data.connected[0]!.factories.map(({ name }) => name)).toEqual([last.name]);
        expect(data.grantOptions.map(({ name }) => name)).toEqual(
          factories.map(({ name }) => name),
        );
      },
    ),
    { examples: [[1_001]], numRuns: 8 },
  );
});
