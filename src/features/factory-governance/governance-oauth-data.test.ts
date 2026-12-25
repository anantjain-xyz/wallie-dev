import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { expect, it } from "vitest";

import { loadOAuthClientData } from "@/features/factory-governance/governance-oauth-data";
import type { Database } from "@/lib/supabase/database.types";

import { postgrestClient } from "../../../test/support/postgrest";

it("loads only the viewer's personal grants and the clients linked to those grants", async () => {
  const requests: URL[] = [];
  const supabase = createClient<Database>("https://oauth.example.test", "viewer-fixture", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        requests.push(url);
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer viewer-fixture");
        expect(url.searchParams.get("workspace_id")).toBe("eq.workspace");
        const resource = url.pathname.split("/").at(-1);
        switch (resource) {
          case "factory_oauth_grants":
            expect(url.searchParams.get("consenting_member_id")).toBe("eq.current-member");
            return Response.json([
              { id: "grant", client_id: "own-client", consenting_member_id: "current-member" },
            ]);
          case "factories":
            return Response.json([{ id: "factory", name: "Customer tools", status: "active" }]);
          case "factory_oauth_grant_bindings":
            expect(url.searchParams.get("grant_id")).toBe("in.(grant)");
            return Response.json([
              { grant_id: "grant", factory_id: "factory", scopes: ["sessions:read"] },
            ]);
          case "factory_oauth_clients":
            expect(url.searchParams.get("id")).toBe("in.(own-client)");
            return Response.json([{ id: "own-client", name: "Release tools", revoked_at: null }]);
          default:
            throw new Error(`Unexpected personal connection resource ${resource}`);
        }
      },
    },
  });

  const data = await loadOAuthClientData(
    { supabase, workspaceId: "workspace" },
    { consentingMemberId: "current-member" },
  );
  expect(requests).toHaveLength(4);
  expect(data.registered).toEqual([]);
  expect(data.grantOptions).toEqual([]);
  expect(data.connected).toEqual([
    expect.objectContaining({
      id: "grant",
      client: { id: "own-client", name: "Release tools", revoked_at: null },
      factories: [{ id: "factory", name: "Customer tools", scopes: ["sessions:read"] }],
    }),
  ]);
});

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

        const data = await loadOAuthClientData(
          { supabase, workspaceId: workspace_id },
          { isOperator: true },
        );

        expect(data.registered[0]!.factories).toEqual([last.name]);
        expect(data.connected[0]!.factories.map(({ name }) => name)).toEqual([last.name]);
        expect(data.grantOptions.map(({ name }) => name)).toEqual(
          factories.map(({ name }) => name),
        );
      },
    ),
    { examples: [[1_001]], numRuns: 8 },
  );
});
