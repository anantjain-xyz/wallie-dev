import { NextRequest, NextResponse } from "next/server";

import { getGitHubConfigStatus } from "@/features/github/config";
import {
  githubConnectFailureReason,
  type GitHubConnectedReason,
} from "@/features/github/connect-errors";
import {
  logGitHubConnectFailure,
  redirectGitHubConnectResult as redirectResult,
  type GitHubConnectDestination,
} from "@/features/github/connect-redirect";
import {
  buildGitHubAuthorizationUrl,
  exchangeGitHubAuthorizationCode,
  listGitHubInstallationsUserCanLink,
  verifyGitHubInstallationOwnership,
} from "@/features/github/oauth";
import {
  syncGitHubRepositoriesForWorkspace,
  upsertGitHubInstallationForWorkspace,
} from "@/features/github/service";
import {
  advanceGitHubInstallFlow,
  consumeGitHubInstallFlow,
  consumeGitHubPickFlow,
  createGitHubChooseFlow,
  githubCodeChallenge,
  githubInstallCookieName,
  githubInstallCookieOptions,
  loadGitHubInstallFlow,
  matchesGitHubStateCookie,
} from "@/features/github/state";
import { parseServerEnv } from "@/env/server";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

async function activateOnboardingGitHubStep(workspaceId: string) {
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

export async function GET(request: NextRequest) {
  const env = parseServerEnv();
  const state = request.nextUrl.searchParams.get("state");
  let destination: GitHubConnectDestination | null = null;
  let workspaceId: string | null = null;
  let installationId: number | null = null;
  // A link flow's failures are worded as a retry of Link, not Install GitHub App.
  let failedStatus: "failed" | "link_failed" = "failed";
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
    if (flow.kind === "link") failedStatus = "link_failed";
    destination = { source: flow.source, workspaceSlug: access.context.workspace.slug };
    if (getGitHubConfigStatus().missingAppKeys.length > 0) {
      return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: "config_missing" });
    }
    if (request.nextUrl.searchParams.has("error")) {
      // The person declined on GitHub. GitHub's error text is not reflected.
      logGitHubConnectFailure("github-callback", "connect failed", {
        installationId,
        reason: "denied",
        workspaceId,
      });
      return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, {
        status: failedStatus,
        reason: "denied",
      });
    }

    if (flow.phase === "pick") {
      // A link flow that has not chosen an installation. The OAuth token only
      // lists what the user may link; nothing is linked here, and choosing one
      // later proves ownership again with a fresh token.
      const code = request.nextUrl.searchParams.get("code");
      if (
        flow.kind !== "link" ||
        !code ||
        code.length > 1024 ||
        !(await consumeGitHubPickFlow(flow))
      ) {
        return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: "invalid_state" });
      }
      const token = await exchangeGitHubAuthorizationCode({
        code,
        codeVerifier: decryptSecretValue(flow.encrypted_code_verifier),
      });
      const choices = await listGitHubInstallationsUserCanLink({ token });
      const currentAccess = await requireWorkspaceAccessById(flow.workspace_id, {
        requireManager: true,
      });
      if (!currentAccess.ok || currentAccess.context.user.id !== flow.user_id) {
        return invalidState();
      }
      if (choices.length === 0) {
        logGitHubConnectFailure("github-callback", "nothing to link", {
          installationId: null,
          reason: "no_linkable_installations",
          workspaceId,
        });
        return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, {
          status: "link_failed",
          reason: "no_linkable_installations",
        });
      }
      const chooseState = await createGitHubChooseFlow({
        choices,
        source: flow.source === "onboarding" ? "onboarding" : "settings",
        userId: flow.user_id,
        workspaceId: flow.workspace_id,
      });
      const response = redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: "choose" });
      // Replaces the consumed pick state: only this browser can choose.
      response.cookies.set(
        githubInstallCookieName,
        chooseState,
        githubInstallCookieOptions(env.NEXT_PUBLIC_APP_URL),
      );
      return response;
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
      logGitHubConnectFailure("github-callback", "repository sync failed", {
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
    logGitHubConnectFailure("github-callback", "connect failed", {
      error,
      installationId,
      reason: reason ?? "unknown",
      workspaceId,
    });
    return redirectResult(env.NEXT_PUBLIC_APP_URL, destination, { status: failedStatus, reason });
  }
}
