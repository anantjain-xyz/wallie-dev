import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod/v4";

import { decryptSecretValue } from "@/lib/secrets/crypto";
import type { Database } from "@/lib/supabase/database.types";

import { rateLimitBackoff } from "../rate-limit-backoff";
import {
  slackAppIdSchema,
  slackChannelIdSchema,
  slackTeamIdSchema,
  slackUserIdSchema,
} from "./contracts";
import { SlackProviderError, verifySlackChannel } from "./provider";

const claimSchema = z.object({
  kind: z.literal("event"),
  queue_id: z.uuid(),
  lease_id: z.uuid(),
  team_id: slackTeamIdSchema,
  app_id: slackAppIdSchema,
  channel_id: slackChannelIdSchema,
  bot_user_id: slackUserIdSchema,
  encrypted_token: z.string().min(1),
  deadline_at: z.iso.datetime({ offset: true }),
});

const claimResult = z.discriminatedUnion("kind", [
  claimSchema,
  z.object({ kind: z.literal("cleanup") }),
]);
const verificationMethod = z.enum(["auth.test", "conversations.info", "users.conversations"]);
const rpcTimeoutMs = 5_000;

type Claim = z.output<typeof claimSchema>;
type Client = Pick<SupabaseClient<Database>, "rpc">;
type MembershipResult =
  | { result: "verified" | "unavailable" | "deferred" }
  | { result: "retry"; retryAfterSeconds: number }
  | {
      result: "rate_limited";
      retryAfterSeconds: number;
      method: z.output<typeof verificationMethod>;
    };
const defaultRetryAfterSeconds = 15;
// A request gets six attempts. Spacing them almost a minute apart keeps a mention
// alive through a few minutes of Slack trouble, whatever the drain's own cadence.
const outageRetryAfterSeconds = 55;
// The database expires a mention whose next attempt would miss its deadline.
const lastAttemptSeconds = 10;

/** Shortens a delay we chose, down to `shortest`, so that one more attempt fits before the deadline. */
function beforeDeadline(delay: number, shortest: number, deadlineAt: string): number {
  const available = Math.floor((Date.parse(deadlineAt) - Date.now()) / 1_000) - lastAttemptSeconds;
  return Math.min(delay, Math.max(shortest, available));
}

class SlackMembershipCooldownError extends Error {
  constructor(readonly deferred: boolean) {
    super("Could not check the Slack membership cooldown.");
  }
}

function providerRetryAfterSeconds(response: Response): number {
  const delay = response.headers.get("Retry-After");
  return delay && /^\d+$/.test(delay)
    ? Math.max(1, Math.min(900, Number(delay)))
    : defaultRetryAfterSeconds;
}

async function verifyClaimChannel(
  admin: Client,
  claim: Claim,
  fetcher: typeof fetch,
): Promise<MembershipResult> {
  const remainingMs = Date.parse(claim.deadline_at) - Date.now();
  if (remainingMs <= 0) return { result: "unavailable" };

  let botAccessToken: string;
  try {
    botAccessToken = decryptSecretValue(claim.encrypted_token);
  } catch {
    return { result: "unavailable" };
  }
  const deadline = AbortSignal.timeout(Math.min(12_000, remainingMs));
  let retryAfterSeconds = defaultRetryAfterSeconds;
  let lastMethod: z.output<typeof verificationMethod> | undefined;
  try {
    await verifySlackChannel(
      {
        botAccessToken,
        botUserId: claim.bot_user_id,
        channelId: claim.channel_id,
        teamId: claim.team_id,
        async beforeMembershipLookup() {
          const { data, error } = await admin
            .rpc("defer_slack_connector_membership_lookup", {
              p_queue_id: claim.queue_id,
              p_lease_id: claim.lease_id,
            })
            .abortSignal(AbortSignal.any([deadline, AbortSignal.timeout(rpcTimeoutMs)]));
          if (error) throw new SlackMembershipCooldownError(false);
          if (data !== "ready") {
            throw new SlackMembershipCooldownError(data === "deferred" || data === "stale");
          }
        },
      },
      async (input, init) => {
        const parsedMethod = verificationMethod.safeParse(
          input instanceof URL ? input.pathname.slice("/api/".length) : undefined,
        );
        lastMethod = parsedMethod.success ? parsedMethod.data : undefined;
        const response = await fetcher(input, {
          ...init,
          signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
        });
        retryAfterSeconds = providerRetryAfterSeconds(response);
        return response;
      },
    );
    return { result: "verified" };
  } catch (error) {
    if (error instanceof SlackMembershipCooldownError) {
      if (error.deferred) return { result: "deferred" };
      throw error;
    }
    if (error instanceof SlackProviderError && error.reason === "rate_limited" && lastMethod) {
      return { result: "rate_limited", retryAfterSeconds, method: lastMethod };
    }
    if (
      error instanceof SlackProviderError &&
      ["unavailable", "rate_limited", "membership_incomplete"].includes(error.reason)
    ) {
      return {
        result: "retry",
        retryAfterSeconds:
          error.reason === "rate_limited"
            ? retryAfterSeconds
            : beforeDeadline(outageRetryAfterSeconds, defaultRetryAfterSeconds, claim.deadline_at),
      };
    }
    return { result: "unavailable" };
  }
}

export async function drainSlackConnectorEvents(
  admin: Client,
  input: { workspaceId?: string; fetcher?: typeof fetch; isShuttingDown?: () => boolean } = {},
) {
  for (let count = 0; count < 4; count++) {
    if (input.isShuttingDown?.()) return false;
    const { data, error } = await admin
      .rpc("claim_slack_connector_event", {
        ...(input.workspaceId ? { p_workspace_id: input.workspaceId } : {}),
      })
      .abortSignal(AbortSignal.timeout(rpcTimeoutMs));
    if (error) throw new Error("Could not claim a Slack connector event.");
    const candidate = data[0];
    if (!candidate) return false;
    const claim = claimResult.parse(candidate);
    if (claim.kind === "cleanup") continue;
    const outcome = await verifyClaimChannel(admin, claim, input.fetcher ?? fetch);
    if (outcome.result === "deferred") continue;
    const requestedDelay = "retryAfterSeconds" in outcome ? outcome.retryAfterSeconds : undefined;
    const backoff = rateLimitBackoff(
      `${claim.team_id}:${claim.app_id}`,
      outcome.result === "rate_limited",
      requestedDelay,
    );
    const retryAfterSeconds =
      backoff === undefined || requestedDelay === undefined
        ? undefined
        : beforeDeadline(backoff, requestedDelay, claim.deadline_at);
    const settled = await admin
      .rpc("settle_slack_connector_event", {
        p_queue_id: claim.queue_id,
        p_lease_id: claim.lease_id,
        p_result: outcome.result,
        ...(outcome.result === "verified"
          ? {
              p_team_id: claim.team_id,
              p_app_id: claim.app_id,
              p_channel_id: claim.channel_id,
              p_bot_user_id: claim.bot_user_id,
            }
          : {}),
        ...(retryAfterSeconds !== undefined ? { p_retry_after_seconds: retryAfterSeconds } : {}),
        ...(outcome.result === "rate_limited" ? { p_rate_limited_method: outcome.method } : {}),
      })
      .abortSignal(AbortSignal.timeout(rpcTimeoutMs));
    // A timed-out settlement may have committed. Let the exact lease and receipt recover it.
    if (settled.error) throw new Error("Could not settle a Slack connector event.");
  }
  return true;
}
