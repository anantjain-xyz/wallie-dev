import "server-only";

import { randomUUID } from "node:crypto";

import { loginCursor, DEFAULT_LOGIN_API_KEY_TTL_MS } from "./login-native";
import type { SupabaseClient } from "@supabase/supabase-js";

import { encryptSecretValue } from "@/lib/secrets/crypto";
import type { Database } from "@/lib/supabase/database.types";

type AdminClient = SupabaseClient<Database>;

const POLL_INTERVAL_MS = 1_000;
const MAX_CONCURRENT_AUTH_FLOWS = 4;
export const CURSOR_AUTH_FLOW_LEASE_MS = 15_000;
/** Give up this long before the lease lapses: another worker's clock decides when it may reclaim. */
const LEASE_SAFETY_MARGIN_MS = 2_000;

export function createCursorAuthClaimToken(workerId: string): string {
  return `${workerId}:${randomUUID()}`;
}

type CursorAuthProcessorOptions = {
  concurrencyLimit?: number;
  pollIntervalMs?: number;
  processFlow?: typeof processNextCursorAuthFlow;
};

export function startCursorAuthProcessor(
  admin: AdminClient,
  workerId: string,
  options: CursorAuthProcessorOptions = {},
) {
  const active = new Set<Promise<void>>();
  const controllers = new Set<AbortController>();
  const concurrencyLimit = options.concurrencyLimit ?? MAX_CONCURRENT_AUTH_FLOWS;
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const processFlow = options.processFlow ?? processNextCursorAuthFlow;
  let stopped = false;

  const tick = () => {
    if (stopped || active.size >= concurrencyLimit) return;
    const controller = new AbortController();
    controllers.add(controller);
    const task = processFlow(admin, workerId, controller.signal)
      .then(() => undefined)
      .catch((error) => console.error("[cursor-auth] processor failed", { error }))
      .finally(() => {
        active.delete(task);
        controllers.delete(controller);
      });
    active.add(task);
  };

  const timer = setInterval(tick, pollIntervalMs);
  tick();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      for (const controller of controllers) controller.abort();
      await Promise.all(active);
    },
  };
}

/**
 * One poll: a single service-role RPC expires overdue flows, reclaims flows
 * whose lease lapsed, and claims the oldest `starting` flow for a fresh claim
 * token. With no active flow it is one cheap EXISTS probe, so an idle worker
 * sends one request per poll.
 */
export async function processNextCursorAuthFlow(
  admin: AdminClient,
  workerId: string,
  shutdownSignal?: AbortSignal,
): Promise<boolean> {
  const claimed = await claimNextCursorAuthFlow(
    admin,
    createCursorAuthClaimToken(workerId),
    Date.now(),
  );
  if (!claimed) return false;
  return processClaimedCursorAuthFlow(admin, claimed.flow, claimed.claimToken, shutdownSignal);
}

export async function claimNextCursorAuthFlow(
  admin: AdminClient,
  claimToken: string,
  nowMs = Date.now(),
): Promise<{ claimToken: string; flow: { id: string; expires_at: string } } | null> {
  const { data, error } = await admin.rpc("claim_next_cursor_auth_flow", {
    p_claim_token: claimToken,
    p_lease_ms: CURSOR_AUTH_FLOW_LEASE_MS,
    p_now: new Date(nowMs).toISOString(),
  });
  if (error) throw error;
  const flow = data?.[0];
  return flow ? { claimToken, flow: { expires_at: flow.expires_at, id: flow.id } } : null;
}

/**
 * Renewals can reach the database out of order, so one only ever moves the lease
 * forward. A renewal that changes no row was either overtaken by a newer one or
 * the claim is gone; the second read tells them apart.
 */
async function renewCursorAuthFlowLease(
  admin: AdminClient,
  flowId: string,
  claimToken: string,
  renewedAtMs: number,
): Promise<"renewed" | "unchanged" | "lost"> {
  const claimedAt = new Date(renewedAtMs).toISOString();
  const { data, error } = await admin
    .from("cursor_auth_flows")
    .update({ claimed_at: claimedAt })
    .eq("id", flowId)
    .eq("claimed_by", claimToken)
    .in("status", ["processing", "prompted"])
    .lt("claimed_at", claimedAt)
    .select("id")
    .maybeSingle();
  if (error) return "unchanged";
  if (data) return "renewed";
  const { data: held, error: readError } = await admin
    .from("cursor_auth_flows")
    .select("id")
    .eq("id", flowId)
    .eq("claimed_by", claimToken)
    .in("status", ["processing", "prompted"])
    .maybeSingle();
  return held || readError ? "unchanged" : "lost";
}

export async function processClaimedCursorAuthFlow(
  admin: AdminClient,
  claimed: { id: string; expires_at: string },
  claimToken: string,
  shutdownSignal?: AbortSignal,
): Promise<boolean> {
  const controller = new AbortController();
  const timeoutMs = Math.max(1, Date.parse(claimed.expires_at) - Date.now());
  let overdue = false;
  let leaseLost = false;
  let leaseRenewedAtMs = Date.now();
  const loseLease = () => {
    leaseLost = true;
    controller.abort();
  };
  const timeout = setTimeout(() => {
    overdue = !controller.signal.aborted;
    controller.abort();
  }, timeoutMs);
  const renewals = new Set<Promise<void>>();
  // A failed or slow request does not mean the claim is lost: the lease outlasts
  // several renewals. Only a renewal that matches no row, or a lease about to
  // lapse, hands the flow back.
  const claimHeartbeat = setInterval(() => {
    const renewedAtMs = Date.now();
    if (renewedAtMs - leaseRenewedAtMs >= CURSOR_AUTH_FLOW_LEASE_MS - LEASE_SAFETY_MARGIN_MS) {
      loseLease();
      return;
    }
    const renewal = renewCursorAuthFlowLease(admin, claimed.id, claimToken, renewedAtMs)
      .then((outcome) => {
        if (outcome === "renewed") leaseRenewedAtMs = Math.max(leaseRenewedAtMs, renewedAtMs);
        else if (outcome === "lost") loseLease();
      })
      .catch(() => undefined)
      .finally(() => renewals.delete(renewal));
    renewals.add(renewal);
  }, POLL_INTERVAL_MS);
  let loginUrlPublicationError: unknown = null;
  const failLoginUrlPublication = (error: unknown) => {
    loginUrlPublicationError = error;
    console.error("[cursor-auth] failed to publish login URL", {
      error: errorMessage(error),
      flowId: claimed.id,
    });
    controller.abort(error);
  };
  const onShutdown = () => controller.abort();
  if (shutdownSignal?.aborted) controller.abort();
  else shutdownSignal?.addEventListener("abort", onShutdown, { once: true });

  try {
    const result = await loginCursor({
      apiKeyName: "Wallie",
      apiKeyTtlMs: DEFAULT_LOGIN_API_KEY_TTL_MS,
      onLoginUrl: async (loginUrl) => {
        await publishCursorLoginUrl(admin, {
          claimToken,
          flowId: claimed.id,
          loginUrl,
        }).then((published) => {
          if (!published) {
            failLoginUrlPublication(
              new Error("Cursor auth flow claim was lost before publishing the login URL."),
            );
          }
        }, failLoginUrlPublication);
      },
      signal: controller.signal,
    });

    const completedAt = new Date().toISOString();
    const expiresAt = new Date(result.apiKeyExpiresAtMs).toISOString();
    await completeCursorAuthFlow(admin, {
      accountEmail: result.email ?? null,
      apiKeyExpiresAt: expiresAt,
      claimedBy: claimToken,
      completedAt,
      encryptedApiKey: encryptSecretValue(result.apiKey),
      flowId: claimed.id,
    });
  } catch (error) {
    const effectiveError = loginUrlPublicationError ?? error;
    const shouldRelease =
      shutdownSignal?.aborted || (leaseLost && !overdue && loginUrlPublicationError === null);
    const shouldExpire = overdue && loginUrlPublicationError === null;
    console.warn("[cursor-auth] sign-in did not complete", {
      flowId: claimed.id,
      outcome: shouldRelease ? "released" : shouldExpire ? "expired" : "error",
    });
    let recordError: unknown = null;
    if (shouldRelease) {
      ({ error: recordError } = await admin
        .from("cursor_auth_flows")
        .update({
          claimed_at: null,
          claimed_by: null,
          error_message: null,
          login_url: null,
          status: "starting",
        })
        .eq("id", claimed.id)
        .eq("claimed_by", claimToken)
        .in("status", ["processing", "prompted"]));
    } else {
      ({ error: recordError } = await admin
        .from("cursor_auth_flows")
        .update({
          error_message: shouldExpire ? "Cursor sign-in expired." : errorMessage(effectiveError),
          status: shouldExpire ? "expired" : "error",
        })
        .eq("id", claimed.id)
        .eq("claimed_by", claimToken)
        .in("status", ["processing", "prompted"]));
    }
    if (recordError) {
      // The claim lease lapses; the next sweep reclaims or expires the flow.
      console.warn("[cursor-auth] could not record the incomplete sign-in", {
        error: errorMessage(recordError),
        flowId: claimed.id,
      });
    }
  } finally {
    clearInterval(claimHeartbeat);
    clearTimeout(timeout);
    await Promise.allSettled(renewals);
    shutdownSignal?.removeEventListener("abort", onShutdown);
  }
  return true;
}

export async function publishCursorLoginUrl(
  admin: AdminClient,
  input: { claimToken: string; flowId: string; loginUrl: string },
): Promise<boolean> {
  const { data, error } = await admin
    .from("cursor_auth_flows")
    .update({ login_url: input.loginUrl, status: "prompted" })
    .eq("id", input.flowId)
    .eq("claimed_by", input.claimToken)
    .in("status", ["processing", "prompted"])
    .select("id")
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function completeCursorAuthFlow(
  admin: AdminClient,
  input: {
    accountEmail: string | null;
    apiKeyExpiresAt: string;
    claimedBy: string;
    completedAt: string;
    encryptedApiKey: string;
    flowId: string;
  },
): Promise<boolean> {
  const { data, error } = await admin.rpc("complete_cursor_auth_flow", {
    p_account_email: input.accountEmail ?? undefined,
    p_api_key_expires_at: input.apiKeyExpiresAt,
    p_claimed_by: input.claimedBy,
    p_completed_at: input.completedAt,
    p_encrypted_api_key: input.encryptedApiKey,
    p_flow_id: input.flowId,
  });
  if (error) throw error;
  return data;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : "Cursor sign-in failed.").slice(0, 500);
}
