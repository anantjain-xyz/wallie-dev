import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod/v4";

import type { Database } from "@/lib/supabase/database.types";

type Client = Pick<SupabaseClient<Database>, "rpc">;

const uuid = z.uuid().toLowerCase();
const revision = z.number().int().positive();
const providerIdentity = {
  provider: z.enum(["github", "linear", "slack"]),
  externalTenantId: z
    .string()
    .min(1)
    .max(192)
    .regex(/^[^\s\p{Cc}]+$/u),
  externalActorId: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\s\p{Cc}]+$/u),
};
const humanActor = z.strictObject({ ...providerIdentity, kind: z.literal("human") });
const serviceActor = z.strictObject({ ...providerIdentity, kind: z.literal("service") });
const installationScope = {
  workspaceId: uuid,
  factoryId: uuid,
  installationGeneration: revision,
};

const actorLinkInput = z.strictObject({
  ...installationScope,
  installationId: uuid,
  actorUserId: uuid,
  actor: z.discriminatedUnion("kind", [
    humanActor,
    serviceActor.extend({ servicePrincipalId: uuid }),
  ]),
});
const revokeActorLinkInput = z.strictObject({ workspaceId: uuid, actorUserId: uuid, linkId: uuid });

function actorParameters(actor: z.output<typeof actorLinkInput>["actor"]) {
  return {
    p_provider: actor.provider,
    p_external_tenant_id: actor.externalTenantId,
    p_external_actor_id: actor.externalActorId,
    p_actor_kind: actor.kind,
  };
}

/** The caller verifies the external actor and authenticates the Wallie operator. */
export async function linkConnectorActor(admin: Client, input: z.input<typeof actorLinkInput>) {
  const link = actorLinkInput.parse(input);
  const { data, error } = await admin.rpc("link_connector_actor", {
    p_workspace_id: link.workspaceId,
    p_factory_id: link.factoryId,
    p_actor_user_id: link.actorUserId,
    p_installation_id: link.installationId,
    p_installation_generation: link.installationGeneration,
    ...actorParameters(link.actor),
    ...(link.actor.kind === "service"
      ? { p_service_principal_id: link.actor.servicePrincipalId }
      : {}),
  });
  if (error) throw error;
  return uuid.parse(data);
}

export async function revokeConnectorActorLink(
  admin: Client,
  input: z.input<typeof revokeActorLinkInput>,
) {
  const link = revokeActorLinkInput.parse(input);
  const { data, error } = await admin.rpc("revoke_connector_actor_link", {
    p_workspace_id: link.workspaceId,
    p_actor_user_id: link.actorUserId,
    p_link_id: link.linkId,
  });
  if (error) throw error;
  return z.boolean().parse(data);
}
