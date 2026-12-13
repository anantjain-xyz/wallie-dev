import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import type { GitHubOwnedInstallation } from "@/features/github/oauth";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Tables } from "@/lib/supabase/database.types";

export const githubInstallCookieName = "wallie-github-install";
export const githubInstallFlowLifetimeSeconds = 10 * 60;
export type GitHubInstallFlow = Tables<"github_install_flows">;

/**
 * The flow state cookie. Its path is `/` so the workspace pages that render the
 * "Link it" picker can read which choose flow belongs to this browser; it stays
 * HttpOnly and SameSite=Lax, and the database keeps only its SHA-256 hash.
 */
export function githubInstallCookieOptions(appUrl: string) {
  return {
    httpOnly: true,
    maxAge: githubInstallFlowLifetimeSeconds,
    path: "/",
    sameSite: "lax" as const,
    secure: new URL(appUrl).protocol === "https:",
  };
}

export function hashGitHubState(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function githubCodeChallenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function matchesGitHubStateCookie(
  state: string | null | undefined,
  cookie: string | null | undefined,
): state is string {
  return Boolean(
    state &&
    cookie &&
    /^[A-Za-z0-9_-]{43}$/.test(state) &&
    /^[A-Za-z0-9_-]{43}$/.test(cookie) &&
    timingSafeEqual(Buffer.from(state), Buffer.from(cookie)),
  );
}

type GitHubFlowInput = {
  source: "onboarding" | "settings";
  userId: string;
  workspaceId: string;
};

/**
 * The most installations a choose flow holds: the bound of
 * `github_install_flows_installation_choices_check` and of
 * `listGitHubInstallationsUserCanLink`.
 */
const MAX_CHOICES = 100;

const choicesSchema = z
  .array(
    z.object({
      id: z.number().int().positive().safe(),
      login: z.string().min(1).max(100),
      type: z.enum(["Organization", "User"]),
    }),
  )
  .min(1)
  .max(MAX_CHOICES);

/** Starts an install flow: GitHub's install page sends the installation id to the callback. */
export async function createGitHubInstallFlow(input: GitHubFlowInput) {
  return (await insertGitHubFlow(input, { kind: "install", phase: "install" })).state;
}

/**
 * Starts a link flow for an installation that is already on GitHub. The flow
 * begins at the authorize phase with the requested installation id, which stays
 * untrusted: the callback links it only after the user's own GitHub OAuth proves
 * they own the account or administer the organization.
 */
export async function createGitHubLinkFlow(input: GitHubFlowInput & { installationId: number }) {
  const { state, verifier } = await insertGitHubFlow(input, {
    installationId: input.installationId,
    kind: "link",
    phase: "authorize",
  });
  return { codeChallenge: githubCodeChallenge(verifier), state };
}

/**
 * Starts a link flow that has not chosen an installation: the callback uses the
 * user's OAuth token only to list the installations they may link, then hands
 * that list to a new `choose` flow ({@link createGitHubChooseFlow}).
 */
export async function createGitHubPickFlow(input: GitHubFlowInput) {
  const { state, verifier } = await insertGitHubFlow(input, { kind: "link", phase: "pick" });
  return { codeChallenge: githubCodeChallenge(verifier), state };
}

/**
 * Stores the installations a pick flow's OAuth proved the user may link, under
 * a new state and PKCE verifier. Choosing one ({@link chooseGitHubLinkInstallation})
 * turns this row into an ordinary authorize-phase link flow.
 */
export async function createGitHubChooseFlow(
  input: GitHubFlowInput & { choices: GitHubOwnedInstallation[] },
) {
  const choices = choicesSchema.parse(
    input.choices.map((choice) => ({
      id: choice.installationId,
      login: choice.targetName,
      type: choice.targetType,
    })),
  );
  return (await insertGitHubFlow(input, { choices, kind: "link", phase: "choose" })).state;
}

type GitHubFlowStart =
  | { kind: "install"; phase: "install" }
  | { installationId: number; kind: "link"; phase: "authorize" }
  | { kind: "link"; phase: "pick" }
  | { choices: z.infer<typeof choicesSchema>; kind: "link"; phase: "choose" };

async function insertGitHubFlow(input: GitHubFlowInput, start: GitHubFlowStart) {
  const admin = createSupabaseAdminClient();
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const now = Date.now();
  const { error: cleanupError } = await admin
    .from("github_install_flows")
    .delete()
    .eq("user_id", input.userId)
    .lt("expires_at", new Date(now).toISOString());
  if (cleanupError) throw cleanupError;

  const { error } = await admin.from("github_install_flows").insert({
    encrypted_code_verifier: encryptSecretValue(verifier),
    expires_at: new Date(now + githubInstallFlowLifetimeSeconds * 1000).toISOString(),
    kind: start.kind,
    phase: start.phase,
    source: input.source,
    state_hash: hashGitHubState(state),
    user_id: input.userId,
    workspace_id: input.workspaceId,
    ...("installationId" in start ? { installation_id: start.installationId } : {}),
    ...("choices" in start ? { installation_choices: start.choices } : {}),
  });
  if (error) throw error;
  return { state, verifier };
}

/** A choose flow's installations, or [] when the row holds none or a malformed list. */
export function githubFlowChoices(flow: Pick<GitHubInstallFlow, "installation_choices">) {
  const parsed = choicesSchema.safeParse(flow.installation_choices);
  if (!parsed.success) return [];
  return parsed.data.map(
    (choice): GitHubOwnedInstallation => ({
      installationId: choice.id,
      targetName: choice.login,
      targetType: choice.type,
    }),
  );
}

export async function loadGitHubInstallFlow(state: string, userId: string) {
  const { data, error } = await createSupabaseAdminClient()
    .from("github_install_flows")
    .select("*")
    .eq("state_hash", hashGitHubState(state))
    .eq("user_id", userId)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function advanceGitHubInstallFlow(flow: GitHubInstallFlow, installationId: number) {
  const { data, error } = await createSupabaseAdminClient()
    .from("github_install_flows")
    .update({ installation_id: installationId, phase: "authorize" })
    .eq("state_hash", flow.state_hash)
    .eq("user_id", flow.user_id)
    .eq("workspace_id", flow.workspace_id)
    .eq("phase", "install")
    .gt("expires_at", new Date().toISOString())
    .select("state_hash")
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function consumeGitHubInstallFlow(flow: GitHubInstallFlow) {
  if (flow.installation_id === null) return false;
  const { data, error } = await createSupabaseAdminClient()
    .from("github_install_flows")
    .delete()
    .eq("state_hash", flow.state_hash)
    .eq("user_id", flow.user_id)
    .eq("workspace_id", flow.workspace_id)
    .eq("phase", "authorize")
    .eq("installation_id", flow.installation_id)
    .gt("expires_at", new Date().toISOString())
    .select("state_hash")
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/**
 * Consumes a pick flow before its OAuth code is exchanged, so a replayed
 * callback cannot list installations twice.
 */
export async function consumeGitHubPickFlow(flow: GitHubInstallFlow) {
  const { data, error } = await createSupabaseAdminClient()
    .from("github_install_flows")
    .delete()
    .eq("state_hash", flow.state_hash)
    .eq("user_id", flow.user_id)
    .eq("workspace_id", flow.workspace_id)
    .eq("kind", "link")
    .eq("phase", "pick")
    .gt("expires_at", new Date().toISOString())
    .select("state_hash")
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/**
 * Moves a choose flow to the authorize phase with one of its own installations,
 * once. The caller has checked that `installationId` is among the flow's
 * choices; the guards here make the transition single-use, bound to the user
 * and workspace, and unexpired.
 */
export async function chooseGitHubLinkInstallation(
  flow: GitHubInstallFlow,
  installationId: number,
) {
  if (!githubFlowChoices(flow).some((choice) => choice.installationId === installationId)) {
    return false;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("github_install_flows")
    .update({ installation_choices: null, installation_id: installationId, phase: "authorize" })
    .eq("state_hash", flow.state_hash)
    .eq("user_id", flow.user_id)
    .eq("workspace_id", flow.workspace_id)
    .eq("kind", "link")
    .eq("phase", "choose")
    .gt("expires_at", new Date().toISOString())
    .select("state_hash")
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/**
 * The installations waiting to be chosen in this browser: the choose flow named
 * by its state cookie, when that flow belongs to this user and workspace and has
 * not expired. Another browser, or a stale or mismatched cookie, sees none, so
 * every installation the picker offers is one this browser can link.
 */
export async function loadGitHubChooseFlowChoices(
  state: string | null | undefined,
  userId: string,
  workspaceId: string,
) {
  if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state)) return [];
  const flow = await loadGitHubInstallFlow(state, userId);
  if (
    !flow ||
    flow.kind !== "link" ||
    flow.phase !== "choose" ||
    flow.workspace_id !== workspaceId
  ) {
    return [];
  }
  return githubFlowChoices(flow);
}

/** The GitHub flow state cookie from a raw Cookie header, if it is well formed. */
export function readGitHubStateCookie(header: string | null) {
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1 || part.slice(0, separator).trim() !== githubInstallCookieName) continue;
    const value = part.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  }
  return null;
}
