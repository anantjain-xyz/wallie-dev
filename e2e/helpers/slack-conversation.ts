import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

async function fixtureRow<T>(operation: PromiseLike<{ data: T; error: unknown }>) {
  const { data, error } = await operation;
  if (error) throw error;
  if (data == null) throw new Error("Slack conversation fixture row is missing.");
  return data;
}

export async function bindSlackConversationFixture(
  admin: SupabaseClient<Database>,
  input: {
    workspaceId: string;
    factoryId: string;
    sessionId: string;
    ownerUserId: string;
    ownerMemberId: string;
    sourceLabel: string;
    sourceUrl: string;
    contributorUserIds?: string[];
  },
) {
  const nonce = randomUUID().slice(0, 8).toUpperCase();
  const teamId = `T${nonce}`;
  const appId = `A${nonce}`;
  const channelId = `C${nonce}`;
  const botId = `U${nonce}0`;
  const threadTs = "1732400000.000000";
  const scope = { p_workspace_id: input.workspaceId, p_factory_id: input.factoryId };
  const installer = { ...scope, p_actor_user_id: input.ownerUserId };
  const installation = await fixtureRow(
    admin
      .rpc("configure_slack_connector_installation", {
        ...installer,
        p_team_id: teamId,
        p_team_name: "Conversation fixture",
        p_app_id: appId,
        p_bot_user_id: botId,
        p_expected_generation: 0,
        p_encrypted_token: "v2.AAAAAAAAAAAAAAAA.QQ.AAAAAAAAAAAAAAAAAAAAAA",
        p_granted_scopes: ["app_mentions:read", "channels:read", "channels:history"],
      })
      .single(),
  );
  const resource = await fixtureRow(
    admin
      .rpc("publish_connector_resource_mapping", {
        ...installer,
        p_installation_id: installation.installation_id,
        p_expected_installation_generation: installation.generation,
        p_resource_kind: "channel",
        p_external_resource_id: channelId,
        p_expected_revision: 0,
        p_enabled: true,
      })
      .single(),
  );
  const actorIds = new Map<string, string>();
  for (const [index, userId] of [
    input.ownerUserId,
    ...(input.contributorUserIds ?? []),
  ].entries()) {
    const actorId = `U${nonce}${index + 1}`;
    await fixtureRow(
      admin.rpc("link_connector_actor", {
        ...scope,
        p_actor_user_id: userId,
        p_installation_id: installation.installation_id,
        p_installation_generation: installation.generation,
        p_provider: "slack",
        p_external_tenant_id: teamId,
        p_external_actor_id: actorId,
        p_actor_kind: "human",
      }),
    );
    actorIds.set(userId, actorId);
  }
  const source = await fixtureRow(
    admin
      .rpc("bind_session_conversation_source_once", {
        ...scope,
        p_session_id: input.sessionId,
        p_actor_member_id: input.ownerMemberId,
        p_provider: "slack",
        p_source_namespace: resource.resource_id,
        p_external_thread_id: threadTs,
        p_label: input.sourceLabel,
        p_source_url: input.sourceUrl,
      })
      .single(),
  );
  const provider = { p_team_id: teamId, p_app_id: appId, p_channel_id: channelId };

  return {
    sourceId: source.id,
    async deliver(index: number, body: string, authorUserId = input.ownerUserId) {
      const actorId = actorIds.get(authorUserId);
      if (!actorId) throw new Error("Slack fixture author has no linked identity.");
      const messageTs = `1732400000.${String(index).padStart(6, "0")}`;
      const accepted = await fixtureRow(
        admin.rpc("enqueue_slack_connector_event", {
          ...provider,
          p_event_id: `${nonce}-${index}`,
          p_action: "created",
          p_thread_ts: threadTs,
          p_message_ts: messageTs,
          p_version_ts: messageTs,
          p_actor_id: actorId,
          p_body: body,
        }),
      );
      if (accepted === "replayed") return { status: "replayed", actorId };
      if (accepted !== "queued") throw new Error(`Expected a queued Slack event, got ${accepted}.`);
      const claim = await fixtureRow(
        admin.rpc("claim_slack_connector_event", { p_workspace_id: input.workspaceId }).single(),
      );
      const status = await fixtureRow(
        admin.rpc("settle_slack_connector_event", {
          ...provider,
          p_queue_id: claim.queue_id,
          p_lease_id: claim.lease_id,
          p_result: "verified",
          p_bot_user_id: botId,
        }),
      );
      if (status !== "appended")
        throw new Error(`Expected an appended Slack reply, got ${status}.`);
      return { status, actorId };
    },
  };
}
