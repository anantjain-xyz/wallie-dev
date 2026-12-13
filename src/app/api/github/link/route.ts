import { NextResponse } from "next/server";
import { z } from "zod";

import { getGitHubConfigStatus } from "@/features/github/config";
import { githubConnectFailureReason } from "@/features/github/connect-errors";
import {
  logGitHubConnectFailure,
  redirectGitHubConnectResult,
  type GitHubConnectDestination,
} from "@/features/github/connect-redirect";
import { loadLinkableGitHubInstallations } from "@/features/github/linkable-installations";
import { buildGitHubAuthorizationUrl } from "@/features/github/oauth";
import {
  chooseGitHubLinkInstallation,
  createGitHubLinkFlow,
  createGitHubPickFlow,
  githubCodeChallenge,
  githubInstallCookieName,
  githubInstallCookieOptions,
  loadGitHubInstallFlow,
  readGitHubStateCookie,
} from "@/features/github/state";
import { resolveAppOrigin } from "@/lib/app-url";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const noStore = { "Cache-Control": "no-store" };
const linkFormSchema = z
  .object({
    installationId: z
      .string()
      .regex(/^[1-9]\d{0,15}$/)
      .transform(Number)
      .pipe(z.number().int().positive().safe())
      .optional(),
    // `pick` asks GitHub which installations the user may link; `link` links one.
    intent: z.enum(["link", "pick"]).default("link"),
    source: z.enum(["onboarding", "settings"]).default("settings"),
    workspaceId: z.string().uuid(),
  })
  .refine((form) => (form.intent === "pick") === (form.installationId === undefined));

function formValue(form: FormData | null, key: string) {
  const value = form?.get(key);
  return typeof value === "string" ? value : undefined;
}

/**
 * Links a GitHub App installation that is already on GitHub to one more
 * workspace, without GitHub's install page (its Configure page keeps Save
 * disabled when nothing changes, so the install callback never fires).
 *
 * A same-origin form posts here; a cross-site request is refused before any
 * flow starts. The caller must manage the workspace, and the workspace must not
 * use a different installation.
 *
 * - `intent=pick` starts a state-cookie + PKCE OAuth flow that links nothing:
 *   `/api/github/callback` uses the token only to list the installations of
 *   this App the user owns or administers, and stores that list in a `choose`
 *   flow bound to this user, workspace and browser.
 * - `installationId=…` is only a request. It is accepted when the installation
 *   is in this browser's `choose` flow for the workspace, or already linked to
 *   another of the user's workspaces. Either way the flow then reaches the
 *   authorize phase, and `/api/github/callback` links the installation only
 *   after the user's own GitHub OAuth proves, again, that they own the account
 *   or administer the organization, and then syncs its repositories.
 */
export async function POST(request: Request) {
  const appOrigin = resolveAppOrigin();
  if (request.headers.get("origin") !== appOrigin) {
    return NextResponse.json(
      { error: "Send this request from Wallie." },
      { status: 403, headers: noStore },
    );
  }

  const form = await request.formData().catch(() => null);
  const parsed = linkFormSchema.safeParse({
    installationId: formValue(form, "installationId"),
    intent: formValue(form, "intent"),
    source: formValue(form, "source"),
    workspaceId: formValue(form, "workspaceId"),
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Choose an installation to link." },
      { status: 400, headers: noStore },
    );
  }
  const { installationId = null, source, workspaceId } = parsed.data;

  const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status, headers: noStore });
  }
  const userId = access.context.user.id;
  const destination: GitHubConnectDestination = {
    source,
    workspaceSlug: access.context.workspace.slug,
  };
  if (getGitHubConfigStatus().missingAppKeys.length > 0) {
    return redirectGitHubConnectResult(appOrigin, destination, { status: "config_missing" });
  }

  try {
    const { data: current, error } = await access.context.supabase
      .from("github_installations")
      .select("installation_id")
      .eq("workspace_id", workspaceId);
    if (error) throw error;
    if ((current ?? []).some((row) => row.installation_id !== installationId)) {
      return failed(appOrigin, destination, "workspace_has_other_installation", {
        installationId,
        workspaceId,
      });
    }

    if (installationId === null) {
      const { codeChallenge, state } = await createGitHubPickFlow({ source, userId, workspaceId });
      return redirectToGitHub(appOrigin, state, codeChallenge);
    }

    // An installation GitHub listed for this browser's pick: its choose flow
    // turns into the authorize phase, keeping its state and PKCE verifier.
    const cookieState = readGitHubStateCookie(request.headers.get("cookie"));
    const pending = cookieState ? await loadGitHubInstallFlow(cookieState, userId) : null;
    if (
      cookieState &&
      pending?.kind === "link" &&
      pending.phase === "choose" &&
      pending.workspace_id === workspaceId
    ) {
      if (await chooseGitHubLinkInstallation(pending, installationId)) {
        const verifier = decryptSecretValue(pending.encrypted_code_verifier);
        return redirectToGitHub(appOrigin, cookieState, githubCodeChallenge(verifier));
      }
    }

    const linkable = await loadLinkableGitHubInstallations(workspaceId);
    if (!linkable.some((candidate) => candidate.installationId === installationId)) {
      return failed(appOrigin, destination, "installation_not_visible", {
        installationId,
        workspaceId,
      });
    }

    const { codeChallenge, state } = await createGitHubLinkFlow({
      installationId,
      source,
      userId,
      workspaceId,
    });
    return redirectToGitHub(appOrigin, state, codeChallenge);
  } catch (error) {
    const reason = githubConnectFailureReason(error, null);
    logGitHubConnectFailure("github-link", "link failed", {
      error,
      installationId,
      reason: reason ?? "unknown",
      workspaceId,
    });
    return redirectGitHubConnectResult(appOrigin, destination, { status: "link_failed", reason });
  }
}

function redirectToGitHub(appOrigin: string, state: string, codeChallenge: string) {
  const response = NextResponse.redirect(buildGitHubAuthorizationUrl({ codeChallenge, state }), {
    status: 303,
    headers: { ...noStore, "Referrer-Policy": "no-referrer" },
  });
  response.cookies.set(githubInstallCookieName, state, githubInstallCookieOptions(appOrigin));
  return response;
}

function failed(
  appOrigin: string,
  destination: GitHubConnectDestination,
  reason: "installation_not_visible" | "workspace_has_other_installation",
  ids: { installationId: number | null; workspaceId: string },
) {
  logGitHubConnectFailure("github-link", "link refused", { ...ids, reason });
  return redirectGitHubConnectResult(appOrigin, destination, { status: "link_failed", reason });
}
