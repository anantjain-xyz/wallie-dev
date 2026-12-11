import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { linkConnectorActor, revokeConnectorActorLink } from "./actors";

const scope = {
  workspaceId: "e9af51b6-77e3-4fd9-82ef-4310d27fdd84",
  factoryId: "5a50927d-3124-4daf-a337-2ced19866412",
  installationGeneration: 4,
};
const externalActor = {
  provider: "github",
  externalTenantId: "1001",
  externalActorId: "2002",
} as const;
const actorUserId = "2897bd8a-918e-46b9-af5f-4cf8bc7f089f";
const actorLinkId = "4b4c5fb5-d98b-456c-ae9a-a80e9bcbe670";
const servicePrincipalId = "b44ff391-186c-489e-9c4c-70d700a9231f";

function clientWithResponse(data: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(data));
  const client = createClient<Database>("https://database.example.test", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  });
  return { client, fetch };
}

describe("connector actor links", () => {
  it("links an exact external service actor to the selected factory principal", async () => {
    const { client, fetch } = clientWithResponse(actorLinkId);
    const installationId = "ee204460-1053-4461-af47-2f35bc16d934";
    await expect(
      linkConnectorActor(client, {
        ...scope,
        actorUserId,
        installationId,
        actor: {
          ...externalActor,
          kind: "service",
          servicePrincipalId,
        },
      }),
    ).resolves.toBe(actorLinkId);

    const request = new Request(...fetch.mock.calls[0]!);
    expect(new URL(request.url).pathname).toBe("/rest/v1/rpc/link_connector_actor");
    expect(await request.json()).toEqual({
      p_workspace_id: scope.workspaceId,
      p_factory_id: scope.factoryId,
      p_actor_user_id: actorUserId,
      p_installation_id: installationId,
      p_installation_generation: scope.installationGeneration,
      p_provider: externalActor.provider,
      p_external_tenant_id: externalActor.externalTenantId,
      p_external_actor_id: externalActor.externalActorId,
      p_actor_kind: "service",
      p_service_principal_id: servicePrincipalId,
    });
  });

  it("revokes only the selected link within the authenticated workspace", async () => {
    const { client, fetch } = clientWithResponse(true);

    await expect(
      revokeConnectorActorLink(client, {
        workspaceId: scope.workspaceId,
        actorUserId,
        linkId: actorLinkId,
      }),
    ).resolves.toBe(true);

    const request = new Request(...fetch.mock.calls[0]!);
    expect(new URL(request.url).pathname).toBe("/rest/v1/rpc/revoke_connector_actor_link");
    expect(await request.json()).toEqual({
      p_workspace_id: scope.workspaceId,
      p_actor_user_id: actorUserId,
      p_link_id: actorLinkId,
    });
  });
});
