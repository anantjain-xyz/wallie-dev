import { NextRequest, NextResponse } from "next/server";

import { getGitHubConfigStatus } from "@/features/github/config";
import {
  githubConnectFailureReason,
  parseGitHubConnectedReason,
  parseGitHubConnectFailureReason,
  type GitHubConnectedReason,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import {
  buildGitHubAuthorizationUrl,
  exchangeGitHubAuthorizationCode,
  verifyGitHubInstallationOwnership,
} from "@/features/github/oauth";
import {
  syncGitHubRepositoriesForWorkspace,
  upsertGitHubInstallationForWorkspace,
} from "@/features/github/service";
import {
  advanceGitHubInstallFlow,
  consumeGitHubInstallFlow,
  githubCodeChallenge,
  githubInstallCookieName,
  githubInstallCookieOptions,
  loadGitHubInstallFlow,
  matchesGitHubStateCookie,
} from "@/features/github/state";
import { parseServerEnv } from "@/env/server";
import { workspaceGitHubCallbackReturnPath, workspaceOnboardingPath } from "@/lib/routes";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type Destination = { source: string; workspaceSlug: string };
type CallbackResult =
  | { status: "config_missing" | "invalid_state" }
  | { status: "connected"; reason?: GitHubConnectedReason }
  | { status: "failed"; reason: GitHubConnectFailureReason | null };

/** Only allowlisted codes reach the URL; anything else is dropped rather than reflected. */
function allowlistedReason(result: CallbackResult) {
  if (result.status === "connected") return parseGitHubConnectedReason(result.reason) ?? undefined;
  if (result.status === "failed")
    return parseGitHubConnectFailureReason(result.reason) ?? undefined;
  return undefined;
}

function redirectResult(appUrl: string, destination: Destination | null, result: CallbackResult) {
  const { status } = result;
  const reason = allowlistedReason(result);
  const query = new URLSearchParams({ github: status });
  if (reason) query.set("reason", reason);
  let path = `/?${query}`;
  if (destination?.source === "onboarding") {
    query.set("step", "github");
    path = `${workspaceOnboardingPath(destination.workspaceSlug)}?${query}`;
  } else if (destination) {
    path = workspaceGitHubCallbackReturnPath(destination.workspaceSlug, status, reason);
  }
  const response = NextResponse.redirect(new URL(path, appUrl), {
    status: 303,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
  response.cookies.set(githubInstallCookieName, "", {
    ...githubInstallCookieOptions(appUrl),
    maxAge: 0,
  });
  return response;
}

export async function activateOnboardingGitHubStep(workspaceId: string) {
  // best-effort: the installation is already connected; this only advances
  // the onboarding hint, and the caller ignores its failure.
  await createSupabaseAdminClient()
    .from("workspace_onboarding")
    .update({
      current_step: "github",
      status: "in_progress",
    })
    .eq("workspace_id", workspaceId)
    .neq("status", "completed");
}

function logConnectFailure(
  message: string,
  details: {
    error?: unknown;
    installationId: number | null;
    reason: GitHubConnectFailureReason | GitHubConnectedReason | "unknown";
    workspaceId: string | null;
  },
) {
  const { error, ...fields } = details;
  // Log only fixed codes and IDs. Error messages can carry OAuth codes, tokens,
  // or upstream diagnostics, so an error contributes its class name only.
  console.error(`[github-callback] ${message}`, {
    ...fields,
    ...(error === undefined
      ? {}
      : { errorName: error instanceof Error ? error.name : typeof error }),
  });
}

export async function GET(request: NextRequest) {
  const env = parseServerEnv();
  const state = request.nextUrl.searchParams.get("state");
  let destination: Destination | null = null;
  let workspaceId: string | null = null;
  let installationId: number | null = null;
  if (!matchesGitHubStateCookie(state, request.cookies.get(githubInstallCookieName)?.value)) {
    return redirectResult(env.NEXT_PUBLIC_APP_URL, null, { status: "invalid_state" });
  }
  const invalidState = () =>
    redirectResult(env.NEXT_PUBLIC_APP_URL, null, { status: "invalid_state" });

  try {
    const user = await getSupabaseUserOrNull(await createSupabaseServerClient());
    if (!user) return invalidState();
    const flow = await loadGitHubInstallFlow(state, user.id);
    if (!flow) return invalidState();
    const access = await requireWorkspaceAccessById(flow.workspace_id, { requireManager: true });
    if (!access.ok || access.context.user.id !== flow.user_id) return invalidState();
    workspaceId = flow.workspace_id;
    installationId = flow.installation_id;
    destination = { source: flow.source, workspaceSlug: access.context.workspace.slug };
    if (getGitHubConfigStatus().missingAppKeys.length > 0) {
      return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: "config_missing" });
    }
    if (request.nextUrl.searchParams.has("error")) {
      // The person declined on GitHub. GitHub's error text is not reflected.
      logConnectFailure("connect failed", { installationId, reason: "denied", workspaceId });
      return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, {
        status: "failed",
        reason: "denied",
      });
    }

    if (flow.phase === "install") {
      const rawId = request.nextUrl.searchParams.get("installation_id") ?? "";
      const requestedInstallationId = Number(rawId);
      if (
        !/^[1-9]\d*$/.test(rawId) ||
        !Number.isSafeInteger(requestedInstallationId) ||
        !(await advanceGitHubInstallFlow(flow, requestedInstallationId))
      ) {
        return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: "invalid_state" });
      }
      const verifier = decryptSecretValue(flow.encrypted_code_verifier);
      // This callback's installation_id is untrusted until the separate user OAuth check.
      return NextResponse.redirect(
        buildGitHubAuthorizationUrl({ state, codeChallenge: githubCodeChallenge(verifier) }),
        {
          status: 303,
          headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
        },
      );
    }

    const code = request.nextUrl.searchParams.get("code");
    if (
      flow.phase !== "authorize" ||
      !flow.installation_id ||
      !code ||
      code.length > 1024 ||
      !(await consumeGitHubInstallFlow(flow))
    ) {
      return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: "invalid_state" });
    }
    // Consume before external requests so concurrent callbacks cannot replay this flow.
    const token = await exchangeGitHubAuthorizationCode({
      code,
      codeVerifier: decryptSecretValue(flow.encrypted_code_verifier),
    });
    await verifyGitHubInstallationOwnership({ installationId: flow.installation_id, token });
    const currentAccess = await requireWorkspaceAccessById(flow.workspace_id, {
      requireManager: true,
    });
    if (!currentAccess.ok || currentAccess.context.user.id !== flow.user_id) {
      return invalidState();
    }
    await upsertGitHubInstallationForWorkspace({
      installationId: flow.installation_id,
      workspaceId: flow.workspace_id,
    });
    // The installation is connected from here on. A repository sync failure is
    // recoverable with Refresh repositories, so it must not read as a failed connect.
    let connectedReason: GitHubConnectedReason | undefined;
    try {
      await syncGitHubRepositoriesForWorkspace({
        installationId: flow.installation_id,
        workspaceId: flow.workspace_id,
      });
    } catch (error) {
      connectedReason = "repositories_unsynced";
      logConnectFailure("repository sync failed", {
        error,
        installationId,
        reason: connectedReason,
        workspaceId,
      });
    }
    if (flow.source === "onboarding") {
      try {
        await activateOnboardingGitHubStep(flow.workspace_id);
      } catch {
        // The installation is connected; a best-effort onboarding hint cannot undo it.
      }
    }
    return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, {
      status: "connected",
      reason: connectedReason,
    });
  } catch (error) {
    // Never expose OAuth codes, tokens, or upstream credential-bearing diagnostics:
    // only a fixed reason code leaves this handler.
    const reason = githubConnectFailureReason(error, null);
    logConnectFailure("connect failed", {
      error,
      installationId,
      reason: reason ?? "unknown",
      workspaceId,
    });
    return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: "failed", reason });
  }
}
