import { randomUUID } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { codexCredentialTag } from "@/lib/agent-credentials/remove-personal";
import {
  cancelCodexDeviceAuthFlow,
  consumeAuthenticatedCodexDeviceAuthFlow,
  deleteCodexDeviceAuthFlow,
  getCodexDeviceAuthFlowSnapshot,
} from "@/lib/codex/device-auth";
import { logServerFailure } from "@/lib/http/server-failure";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export const runtime = "nodejs";

/** Postgres refuses to compare any other text with a flow id, so such an id names no flow. */
const flowIdSchema = z.string().uuid();

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const flowId = request.nextUrl.searchParams.get("flowId");
  if (!flowId) {
    return respondError("state_missing", 400);
  }

  const denied = await checkRequestWorkspaceAccess(request);
  if (denied) return denied.response;

  const snapshot = flowIdSchema.safeParse(flowId).success
    ? await getCodexDeviceAuthFlowSnapshot({ flowId, userId: user.id })
    : null;
  if (!snapshot) {
    return respondError("state_invalid", 404);
  }

  if (snapshot.status !== "authenticated") {
    return NextResponse.json(snapshot);
  }

  const authenticated = await consumeAuthenticatedCodexDeviceAuthFlow({ flowId, userId: user.id });
  if (!authenticated) {
    return respondError("state_invalid", 409);
  }

  const now = new Date().toISOString();
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("user_codex_credentials")
    .upsert(
      {
        access_token_expires_at: null,
        account_email: authenticated.metadata.accountEmail,
        account_id: authenticated.metadata.accountId,
        auth_cache_last_refresh: authenticated.metadata.lastRefresh,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_generation: randomUUID(),
        credential_type: "chatgpt_auth_json",
        credential_version: 1,
        encrypted_credential: encryptSecretValue(authenticated.authJson),
        scope: null,
        updated_at: now,
        user_id: user.id,
      },
      { onConflict: "user_id" },
    )
    .select(
      "account_email, auth_cache_last_refresh, credential_generation, credential_type, credential_version, updated_at",
    )
    .single();

  if (error) {
    logServerFailure("codex-callback credential save", error);
    return respondError("persist_failed", 500);
  }

  await deleteCodexDeviceAuthFlow({
    flowId,
    userId: user.id,
  });

  return NextResponse.json({
    accountEmail: data.account_email,
    connected: true,
    credentialTag: codexCredentialTag(data),
    credentialType: data.credential_type,
    updatedAt: data.updated_at,
  });
}

export async function DELETE(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const flowId = request.nextUrl.searchParams.get("flowId");
  if (!flowId) {
    return NextResponse.json({ error: "Missing flowId." }, { status: 400 });
  }

  const denied = await checkRequestWorkspaceAccess(request);
  if (denied) return denied.response;

  const canceled =
    flowIdSchema.safeParse(flowId).success &&
    (await cancelCodexDeviceAuthFlow({ flowId, userId: user.id }));
  return NextResponse.json({ canceled });
}

/**
 * Polling and cancelling act on an existing flow, which records its own sandbox
 * provider and connection revision; device-auth reattaches with exactly those.
 * They must not depend on which providers are ready now: a flow whose provider
 * stopped validating mid-flow must still be cancellable.
 */
async function checkRequestWorkspaceAccess(
  request: NextRequest,
): Promise<{ response: NextResponse } | null> {
  const workspaceId = request.nextUrl.searchParams.get("workspaceId");
  if (!workspaceId) return null;

  const access = await requireWorkspaceAccessById(workspaceId);
  if (!access.ok) {
    return {
      response: NextResponse.json({ error: access.error }, { status: access.status }),
    };
  }
  return null;
}

function respondError(flash: string, status: number) {
  return NextResponse.json({ error: flash, status: flash }, { status });
}
