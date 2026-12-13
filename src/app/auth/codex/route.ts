import { NextRequest, NextResponse } from "next/server";

import { normalizeNextPath, resolveAuthenticatedSettingsPath } from "@/lib/auth";
import { loadCodexAuthSandboxConnection } from "@/lib/codex/auth-sandbox-connection";
import { CodexAuthSandboxUnavailableError } from "@/lib/codex/auth-sandbox-selection";
import { SANDBOX_TIMEOUT_MESSAGE } from "@/lib/codex/contracts";
import { startCodexDeviceAuthFlow, type CodexDeviceAuthSnapshot } from "@/lib/codex/device-auth";
import { loginPath } from "@/lib/routes";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  const acceptsJson = wantsJson(request);

  const fallbackSettingsPath = user ? await resolveAuthenticatedSettingsPath(supabase) : "/";
  const next = normalizeNextPath(request.nextUrl.searchParams.get("next"), fallbackSettingsPath);

  if (!user) {
    if (acceptsJson) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    return NextResponse.redirect(
      new URL(loginPath(`/auth/codex?next=${encodeURIComponent(next)}`), request.url),
      { status: 303 },
    );
  }

  if (!acceptsJson) {
    const url = new URL(next, request.url);
    url.searchParams.set("codex_connect", "chatgpt_device_required");
    return NextResponse.redirect(url, { status: 303 });
  }

  const workspaceId = request.nextUrl.searchParams.get("workspaceId");
  const access = await requireWorkspaceAccessById(workspaceId);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  let sandboxConnection: Awaited<ReturnType<typeof loadCodexAuthSandboxConnection>>;
  try {
    sandboxConnection = await loadCodexAuthSandboxConnection(
      createSupabaseAdminClient(),
      access.context.workspace.id,
    );
  } catch (error) {
    if (error instanceof CodexAuthSandboxUnavailableError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }

  try {
    const flow = await startCodexDeviceAuthFlow({
      connection: sandboxConnection.connection,
      userId: user.id,
      workspaceId: access.context.workspace.id,
    });
    return NextResponse.json(flow, { status: startStatus(flow) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to start Codex sign-in." },
      { status: 500 },
    );
  }
}

/** A sandbox that didn't start in time is a retryable 503; other start failures stay 500. */
function startStatus(flow: CodexDeviceAuthSnapshot): number {
  if (flow.status !== "error") return 202;
  return flow.error === SANDBOX_TIMEOUT_MESSAGE ? 503 : 500;
}

function wantsJson(request: NextRequest): boolean {
  return request.headers.get("accept")?.includes("application/json") ?? false;
}
