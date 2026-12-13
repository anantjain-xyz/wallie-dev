import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const mocked = vi.hoisted(() => ({
  advance: vi.fn(),
  consume: vi.fn(),
  consumePick: vi.fn(),
  createChoose: vi.fn(),
  listOwned: vi.fn(),
  loadFlow: vi.fn(),
  access: vi.fn(),
  user: vi.fn(),
  server: vi.fn(),
  config: vi.fn(),
  authorizationUrl: vi.fn(),
  exchange: vi.fn(),
  verifyOwnership: vi.fn(),
  upsert: vi.fn(),
  sync: vi.fn(),
  decrypt: vi.fn(),
  from: vi.fn(),
  update: vi.fn(),
  eq: vi.fn(),
  neq: vi.fn(),
}));

vi.mock("@/env/server", () => ({
  parseServerEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://wallie.dev" }),
}));
vi.mock("@/features/github/config", () => ({ getGitHubConfigStatus: mocked.config }));
vi.mock("@/features/github/oauth", () => ({
  buildGitHubAuthorizationUrl: mocked.authorizationUrl,
  exchangeGitHubAuthorizationCode: mocked.exchange,
  listGitHubInstallationsUserCanLink: mocked.listOwned,
  verifyGitHubInstallationOwnership: mocked.verifyOwnership,
}));
vi.mock("@/features/github/service", () => ({
  syncGitHubRepositoriesForWorkspace: mocked.sync,
  upsertGitHubInstallationForWorkspace: mocked.upsert,
}));
vi.mock("@/features/github/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/github/state")>()),
  advanceGitHubInstallFlow: mocked.advance,
  consumeGitHubInstallFlow: mocked.consume,
  consumeGitHubPickFlow: mocked.consumePick,
  createGitHubChooseFlow: mocked.createChoose,
  loadGitHubInstallFlow: mocked.loadFlow,
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.user }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocked.server }));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({ from: mocked.from }),
}));
vi.mock("@/lib/secrets/crypto", () => ({ decryptSecretValue: mocked.decrypt }));

import {
  GitHubConnectError,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import { githubCodeChallenge, githubInstallCookieName } from "@/features/github/state";
import { GET } from "./route";

const state = "s".repeat(43);
const verifier = "v".repeat(43);
const userId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const dummyToken = "ghu_PRIVATE_TEST_TOKEN";
const authorizationUrl = "https://github.com/login/oauth/authorize?state=opaque";
const flow = {
  state_hash: "hash-of-state",
  user_id: userId,
  workspace_id: workspaceId,
  encrypted_code_verifier: "encrypted-verifier",
  expires_at: "2099-01-01T00:00:00Z",
  kind: "install",
  phase: "authorize",
  installation_id: 71,
  installation_choices: null,
  source: "settings",
};
const access = {
  ok: true,
  context: { user: { id: userId }, workspace: { id: workspaceId, slug: "acme" } },
};

function request(query: Record<string, string | undefined> = {}, cookie: string | null = state) {
  const url = new URL("https://wallie.dev/api/github/callback");
  url.searchParams.set("state", state);
  url.searchParams.set("code", "oauth-code");
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return new NextRequest(url, {
    headers: cookie === null ? {} : { Cookie: `${githubInstallCookieName}=${cookie}` },
  });
}

function expectNoPublication() {
  expect(mocked.upsert).not.toHaveBeenCalled();
  expect(mocked.sync).not.toHaveBeenCalled();
  expect(mocked.from).not.toHaveBeenCalled();
}

function expectRedirect(response: Response, target: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(`https://wallie.dev${target}`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  const cookie = response.headers.get("set-cookie");
  expect(cookie).toContain(`${githubInstallCookieName}=`);
  expect(cookie).toContain("Max-Age=0");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("Path=/api/github");
  expect(cookie).toContain("SameSite=lax");
}

let errorLog: MockInstance<typeof console.error>;

function expectNoSecretsLogged() {
  const logged = JSON.stringify(errorLog.mock.calls);
  for (const secret of [dummyToken, "oauth-code", verifier, "private"]) {
    expect(logged).not.toContain(secret);
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocked.config.mockReturnValue({ missingAppKeys: [] });
  mocked.server.mockResolvedValue({});
  mocked.user.mockResolvedValue({ id: userId });
  mocked.loadFlow.mockResolvedValue({ ...flow });
  mocked.access.mockResolvedValue(access);
  mocked.advance.mockResolvedValue(true);
  mocked.consume.mockResolvedValue(true);
  mocked.decrypt.mockReturnValue(verifier);
  mocked.authorizationUrl.mockReturnValue(authorizationUrl);
  mocked.exchange.mockResolvedValue(dummyToken);
  mocked.verifyOwnership.mockResolvedValue(undefined);
  mocked.upsert.mockResolvedValue({});
  mocked.sync.mockResolvedValue({});
  mocked.neq.mockResolvedValue({ data: null, error: null });
  mocked.eq.mockReturnValue({ neq: mocked.neq });
  mocked.update.mockReturnValue({ eq: mocked.eq });
  mocked.from.mockReturnValue({ update: mocked.update });
});

describe("GET /api/github/callback state and access checks", () => {
  it.each([
    { query: {}, cookie: null },
    { query: {}, cookie: "different-cookie" },
    { query: {}, cookie: "x".repeat(43) },
    { query: { state: undefined }, cookie: state },
    { query: { state: "" }, cookie: state },
    { query: { state: "a".repeat(42) }, cookie: "a".repeat(42) },
    { query: { state: "+".repeat(43) }, cookie: "+".repeat(43) },
  ])(
    "rejects a missing or invalid cookie/state pair before loading auth",
    async ({ query, cookie }) => {
      const response = await GET(request(query, cookie));
      expectRedirect(response, "/?github=invalid_state");
      expect(mocked.user).not.toHaveBeenCalled();
      expect(mocked.loadFlow).not.toHaveBeenCalled();
      expectNoPublication();
    },
  );

  it("requires an authenticated user even with a matching cookie", async () => {
    mocked.user.mockResolvedValue(null);
    expectRedirect(await GET(request()), "/?github=invalid_state");
    expect(mocked.loadFlow).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it("loads the flow for this user and rejects missing, expired, or consumed flows", async () => {
    mocked.loadFlow.mockResolvedValue(null);
    expectRedirect(await GET(request()), "/?github=invalid_state");
    expect(mocked.loadFlow).toHaveBeenCalledWith(state, userId);
    expect(mocked.access).not.toHaveBeenCalled();
    expect(mocked.exchange).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it.each([
    { ok: false, error: "Forbidden", status: 403 },
    { ok: true, context: { user: { id: "different-user" }, workspace: { slug: "acme" } } },
  ])("rejects revoked manager access or an identity mismatch", async (result) => {
    mocked.access.mockResolvedValue(result);
    expectRedirect(await GET(request()), "/?github=invalid_state");
    expect(mocked.access).toHaveBeenCalledWith(workspaceId, { requireManager: true });
    expect(mocked.consume).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it("rejects a flow returned for another user", async () => {
    mocked.loadFlow.mockResolvedValue({ ...flow, user_id: "other-user" });
    expectRedirect(await GET(request()), "/?github=invalid_state");
    expect(mocked.exchange).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it.each(["settings", "onboarding"])("handles missing OAuth config for %s", async (source) => {
    mocked.loadFlow.mockResolvedValue({ ...flow, source });
    mocked.config.mockReturnValue({ missingAppKeys: ["GITHUB_APP_CLIENT_SECRET"] });
    const expected =
      source === "onboarding"
        ? "/w/acme/onboarding?github=config_missing&step=github"
        : "/w/acme/workspace/integrations?github=config_missing";
    expectRedirect(await GET(request()), expected);
    expect(mocked.consume).not.toHaveBeenCalled();
    expect(mocked.exchange).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it("handles denied OAuth authorization without consuming or exchanging", async () => {
    const response = await GET(
      request({ error: "access_denied", error_description: "<script>reflected</script>" }),
    );
    expectRedirect(response, "/w/acme/workspace/integrations?github=failed&reason=denied");
    expect(errorLog).toHaveBeenCalledWith("[github-callback] connect failed", {
      installationId: 71,
      reason: "denied",
      workspaceId,
    });
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("reflected");
    expect(mocked.consume).not.toHaveBeenCalled();
    expect(mocked.exchange).not.toHaveBeenCalled();
    expectNoPublication();
  });
});

describe("installation callback first hop", () => {
  beforeEach(() => {
    mocked.loadFlow.mockResolvedValue({
      ...flow,
      phase: "install",
      installation_id: null,
      source: "onboarding",
    });
  });

  it("advances the flow and redirects to OAuth without syncing or touching onboarding", async () => {
    const response = await GET(request({ installation_id: "71", code: undefined }));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(authorizationUrl);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(mocked.advance).toHaveBeenCalledWith(expect.objectContaining({ phase: "install" }), 71);
    expect(mocked.authorizationUrl).toHaveBeenCalledWith({
      state,
      codeChallenge: githubCodeChallenge(verifier),
    });
    expect(mocked.advance.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.authorizationUrl.mock.invocationCallOrder[0]!,
    );
    expect(mocked.consume).not.toHaveBeenCalled();
    expect(mocked.exchange).not.toHaveBeenCalled();
    expect(mocked.verifyOwnership).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it.each([
    undefined,
    "",
    "0",
    "-1",
    "01",
    "+1",
    " 1",
    "1 ",
    "1.0",
    "1e2",
    "0x10",
    "71junk",
    "9007199254740992",
  ])("rejects installation ID %s with strict integer parsing", async (installationId) => {
    expectRedirect(
      await GET(request({ installation_id: installationId })),
      "/w/acme/onboarding?github=invalid_state&step=github",
    );
    expect(mocked.advance).not.toHaveBeenCalled();
    expect(mocked.authorizationUrl).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it("rejects a first-hop replay that loses the phase transition", async () => {
    mocked.advance.mockResolvedValue(false);
    expectRedirect(
      await GET(request({ installation_id: "71" })),
      "/w/acme/onboarding?github=invalid_state&step=github",
    );
    expect(mocked.authorizationUrl).not.toHaveBeenCalled();
    expectNoPublication();
  });
});

describe("OAuth callback second hop", () => {
  it("uses the persisted installation ID and consumes before any OAuth exchange", async () => {
    const response = await GET(request({ installation_id: "99999" }));
    expectRedirect(response, "/w/acme/workspace/integrations?github=connected");
    expect(mocked.consume).toHaveBeenCalledWith(expect.objectContaining({ installation_id: 71 }));
    expect(mocked.exchange).toHaveBeenCalledWith({ code: "oauth-code", codeVerifier: verifier });
    expect(mocked.verifyOwnership).toHaveBeenCalledWith({ installationId: 71, token: dummyToken });
    expect(mocked.upsert).toHaveBeenCalledWith({ installationId: 71, workspaceId });
    expect(mocked.sync).toHaveBeenCalledWith({ installationId: 71, workspaceId });
    expect(mocked.consume.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.exchange.mock.invocationCallOrder[0]!,
    );
    expect(mocked.exchange.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.verifyOwnership.mock.invocationCallOrder[0]!,
    );
    expect(mocked.verifyOwnership.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.upsert.mock.invocationCallOrder[0]!,
    );
    expect(mocked.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.sync.mock.invocationCallOrder[0]!,
    );
    expect(mocked.access).toHaveBeenCalledTimes(2);
    expect(mocked.from).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("prevents replay after a successful consume", async () => {
    mocked.consume.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=connected");
    expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=invalid_state");
    expect(mocked.exchange).toHaveBeenCalledTimes(1);
    expect(mocked.verifyOwnership).toHaveBeenCalledTimes(1);
    expect(mocked.sync).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, "", "a".repeat(1025)])(
    "rejects missing/oversized OAuth codes before consume",
    async (code) => {
      expectRedirect(
        await GET(request({ code })),
        "/w/acme/workspace/integrations?github=invalid_state",
      );
      expect(mocked.consume).not.toHaveBeenCalled();
      expect(mocked.exchange).not.toHaveBeenCalled();
      expectNoPublication();
    },
  );

  it.each([{ phase: "invalid" }, { installation_id: null }, { installation_id: 0 }])(
    "rejects invalid flow phase or missing persisted installation",
    async (overrides) => {
      mocked.loadFlow.mockResolvedValue({ ...flow, ...overrides });
      expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=invalid_state");
      expect(mocked.consume).not.toHaveBeenCalled();
      expectNoPublication();
    },
  );

  it("does not synchronize an installation when ownership verification rejects", async () => {
    mocked.verifyOwnership.mockRejectedValue(
      new Error(`inaccessible installation with token ${dummyToken}`),
    );
    const response = await GET(request());
    expectRedirect(response, "/w/acme/workspace/integrations?github=failed");
    expect(response.headers.get("location")).not.toContain(dummyToken);
    expect(await response.text()).not.toContain(dummyToken);
    expect(mocked.access).toHaveBeenCalledTimes(1);
    expectNoSecretsLogged();
    expectNoPublication();
  });

  it("proves ownership again for each workspace that links the same installation", async () => {
    const secondWorkspaceId = "33333333-3333-4333-8333-333333333333";
    mocked.loadFlow
      .mockResolvedValueOnce({ ...flow })
      .mockResolvedValueOnce({ ...flow, workspace_id: secondWorkspaceId });
    mocked.verifyOwnership
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new GitHubConnectError("not_org_admin"));

    expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=connected");
    expectRedirect(
      await GET(request()),
      "/w/acme/workspace/integrations?github=failed&reason=not_org_admin",
    );

    expect(mocked.access).toHaveBeenCalledWith(secondWorkspaceId, { requireManager: true });
    expect(mocked.verifyOwnership).toHaveBeenCalledTimes(2);
    expect(mocked.verifyOwnership).toHaveBeenLastCalledWith({
      installationId: 71,
      token: dummyToken,
    });
    expect(mocked.upsert).toHaveBeenCalledOnce();
    expect(mocked.upsert).toHaveBeenCalledWith({ installationId: 71, workspaceId });
  });

  it.each([
    { ok: false, status: 403, error: "Manager access revoked" },
    { ok: true, context: { user: { id: "another-user" }, workspace: { slug: "acme" } } },
  ])(
    "rechecks manager access and identity after OAuth before synchronization",
    async (currentAccess) => {
      mocked.access.mockResolvedValueOnce(access).mockResolvedValueOnce(currentAccess);
      expectRedirect(await GET(request()), "/?github=invalid_state");
      expect(mocked.verifyOwnership).toHaveBeenCalled();
      expect(mocked.access).toHaveBeenCalledTimes(2);
      expectNoPublication();
    },
  );

  it("advances onboarding only after verified synchronization and preserves completed rows", async () => {
    mocked.loadFlow.mockResolvedValue({ ...flow, source: "onboarding" });
    expectRedirect(await GET(request()), "/w/acme/onboarding?github=connected&step=github");
    expect(mocked.from).toHaveBeenCalledWith("workspace_onboarding");
    expect(mocked.update).toHaveBeenCalledWith({ current_step: "github", status: "in_progress" });
    expect(mocked.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
    expect(mocked.neq).toHaveBeenCalledWith("status", "completed");
    expect(mocked.sync.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.update.mock.invocationCallOrder[0]!,
    );
  });

  it("keeps the successful connection when a best-effort onboarding update fails", async () => {
    mocked.loadFlow.mockResolvedValue({ ...flow, source: "onboarding" });
    mocked.neq.mockRejectedValue(new Error("onboarding unavailable"));
    expectRedirect(await GET(request()), "/w/acme/onboarding?github=connected&step=github");
    expect(mocked.sync).toHaveBeenCalledOnce();
  });

  it.each(["loadFlow", "access", "consume", "decrypt", "exchange", "upsert"] as const)(
    "returns a generic token-free error and logs only the reason when %s throws",
    async (operation) => {
      const error = new Error(`private code=oauth-code secret=${dummyToken}`);
      if (operation === "decrypt")
        mocked.decrypt.mockImplementationOnce(() => {
          throw error;
        });
      else mocked[operation].mockRejectedValueOnce(error);
      const response = await GET(request());
      const beforeFlow = operation === "loadFlow" || operation === "access";
      const destination = beforeFlow
        ? "/?github=failed"
        : "/w/acme/workspace/integrations?github=failed";
      expectRedirect(response, destination);
      expect(JSON.stringify([...response.headers])).not.toContain(dummyToken);
      expect(await response.text()).not.toContain(dummyToken);
      expect(errorLog).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledWith("[github-callback] connect failed", {
        errorName: "Error",
        installationId: beforeFlow ? null : 71,
        reason: "unknown",
        workspaceId: beforeFlow ? null : workspaceId,
      });
      expectNoSecretsLogged();
    },
  );

  it.each([
    ["exchange", "authorization_failed"],
    ["exchange", "github_unavailable"],
    ["verifyOwnership", "installation_not_visible"],
    ["verifyOwnership", "installation_suspended"],
    ["verifyOwnership", "wrong_app"],
    ["verifyOwnership", "not_account_owner"],
    ["verifyOwnership", "not_org_admin"],
    ["upsert", "workspace_has_other_installation"],
  ] as const)(
    "redirects with the allowlisted reason when %s fails with %s",
    async (operation, reason: GitHubConnectFailureReason) => {
      mocked[operation].mockRejectedValue(
        new GitHubConnectError(reason, `upstream detail ${dummyToken}`),
      );
      for (const source of ["settings", "onboarding"]) {
        mocked.loadFlow.mockResolvedValueOnce({ ...flow, source });
        const response = await GET(request());
        expectRedirect(
          response,
          source === "onboarding"
            ? `/w/acme/onboarding?github=failed&reason=${reason}&step=github`
            : `/w/acme/workspace/integrations?github=failed&reason=${reason}`,
        );
        expect(JSON.stringify([...response.headers])).not.toContain(dummyToken);
      }
      expect(errorLog).toHaveBeenCalledWith("[github-callback] connect failed", {
        errorName: "GitHubConnectError",
        installationId: 71,
        reason,
        workspaceId,
      });
      expectNoSecretsLogged();
      expect(mocked.sync).not.toHaveBeenCalled();
    },
  );

  it("never reflects a reason outside the allowlist", async () => {
    mocked.exchange.mockRejectedValueOnce(
      new GitHubConnectError("https://attacker.invalid" as GitHubConnectFailureReason),
    );
    expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=failed");
    mocked.exchange.mockRejectedValueOnce(
      Object.assign(new Error("lookalike"), { reason: "not_org_admin" }),
    );
    expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=failed");
  });

  it.each(["settings", "onboarding"])(
    "keeps a connected installation when repository sync fails afterwards (%s)",
    async (source) => {
      mocked.loadFlow.mockResolvedValue({ ...flow, source });
      mocked.sync.mockRejectedValueOnce(new Error(`sync failed for ${dummyToken}`));
      const response = await GET(request());
      expectRedirect(
        response,
        source === "onboarding"
          ? "/w/acme/onboarding?github=connected&reason=repositories_unsynced&step=github"
          : "/w/acme/workspace/integrations?github=connected&reason=repositories_unsynced",
      );
      expect(mocked.upsert).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledWith("[github-callback] repository sync failed", {
        errorName: "Error",
        installationId: 71,
        reason: "repositories_unsynced",
        workspaceId,
      });
      expectNoSecretsLogged();
      if (source === "onboarding") {
        expect(mocked.update).toHaveBeenCalledWith({
          current_step: "github",
          status: "in_progress",
        });
      } else {
        expect(mocked.from).not.toHaveBeenCalled();
      }
    },
  );
});

describe("a link flow started by /api/github/link", () => {
  // /api/github/link stores the requested installation at the authorize phase,
  // so the callback's OAuth proof is the only thing that can link it.
  const linkFlow = {
    ...flow,
    kind: "link",
    phase: "authorize",
    installation_id: 71,
    source: "onboarding",
  };

  beforeEach(() => {
    mocked.loadFlow.mockResolvedValue({ ...linkFlow });
  });

  it("rejects a state that does not match this browser's cookie", async () => {
    expectRedirect(await GET(request({}, "x".repeat(43))), "/?github=invalid_state");
    expect(mocked.loadFlow).not.toHaveBeenCalled();
    expect(mocked.consume).not.toHaveBeenCalled();
    expect(mocked.exchange).not.toHaveBeenCalled();
    expectNoPublication();
  });

  it("refuses an installation that is not among the user's own GitHub installations", async () => {
    mocked.verifyOwnership.mockRejectedValue(
      new GitHubConnectError("installation_not_visible", "not in /user/installations"),
    );
    expectRedirect(
      await GET(request()),
      "/w/acme/onboarding?github=link_failed&reason=installation_not_visible&step=github",
    );
    expect(mocked.verifyOwnership).toHaveBeenCalledWith({ installationId: 71, token: dummyToken });
    expectNoPublication();
  });

  it("links and syncs the proven installation without the GitHub install page", async () => {
    expectRedirect(await GET(request()), "/w/acme/onboarding?github=connected&step=github");
    expect(mocked.advance).not.toHaveBeenCalled();
    expect(mocked.authorizationUrl).not.toHaveBeenCalled();
    expect(mocked.upsert).toHaveBeenCalledExactlyOnceWith({ installationId: 71, workspaceId });
    expect(mocked.sync).toHaveBeenCalledExactlyOnceWith({ installationId: 71, workspaceId });
    expect(mocked.verifyOwnership.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.upsert.mock.invocationCallOrder[0]!,
    );
  });

  it("reports a workspace that took a different installation in the meantime", async () => {
    mocked.upsert.mockRejectedValue(new GitHubConnectError("workspace_has_other_installation"));
    expectRedirect(
      await GET(request()),
      "/w/acme/onboarding?github=link_failed&reason=workspace_has_other_installation&step=github",
    );
    expect(mocked.sync).not.toHaveBeenCalled();
  });

  it.each([
    [{ error: "access_denied" }, "link_failed&reason=denied"],
    [{}, "link_failed"],
  ])("words a link flow's failures as link failures (%o)", async (query, status) => {
    if (!("error" in query)) mocked.exchange.mockRejectedValue(new Error("unknown"));
    expectRedirect(await GET(request(query)), `/w/acme/onboarding?github=${status}&step=github`);
    expectNoPublication();
  });

  it("refuses to treat a choose flow as authorized", async () => {
    mocked.loadFlow.mockResolvedValue({
      ...linkFlow,
      installation_choices: [{ id: 71, login: "acme", type: "Organization" }],
      installation_id: null,
      phase: "choose",
    });
    expectRedirect(await GET(request()), "/w/acme/onboarding?github=invalid_state&step=github");
    expect(mocked.consume).not.toHaveBeenCalled();
    expect(mocked.exchange).not.toHaveBeenCalled();
    expectNoPublication();
  });
});

describe("a pick flow started by Find on GitHub", () => {
  // The OAuth token only lists the installations the user may link. Nothing is
  // linked here; the choose flow it leaves behind needs this browser's cookie.
  const pickFlow = { ...flow, kind: "link", phase: "pick", installation_id: null };
  const owned = [
    { installationId: 71, targetName: "acme", targetType: "Organization" },
    { installationId: 88, targetName: "riley", targetType: "User" },
  ];
  const chooseState = "c".repeat(43);

  beforeEach(() => {
    mocked.loadFlow.mockResolvedValue({ ...pickFlow });
    mocked.consumePick.mockResolvedValue(true);
    mocked.listOwned.mockResolvedValue(owned);
    mocked.createChoose.mockResolvedValue(chooseState);
  });

  it("consumes the pick, lists owned installations, and hands this browser a choose flow", async () => {
    const response = await GET(request({ installation_id: "99999" }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://wallie.dev/w/acme/workspace/integrations?github=choose",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${githubInstallCookieName}=${chooseState}`);
    expect(cookie).not.toContain(`${githubInstallCookieName}=${state}`);
    expect(cookie).toContain("Max-Age=600");
    for (const attribute of ["HttpOnly", "Secure", "Path=/api/github", "SameSite=lax"]) {
      expect(cookie).toContain(attribute);
    }

    expect(mocked.consumePick).toHaveBeenCalledWith(expect.objectContaining({ phase: "pick" }));
    expect(mocked.exchange).toHaveBeenCalledWith({ code: "oauth-code", codeVerifier: verifier });
    expect(mocked.listOwned).toHaveBeenCalledExactlyOnceWith({ token: dummyToken });
    expect(mocked.createChoose).toHaveBeenCalledExactlyOnceWith({
      choices: owned,
      source: "settings",
      userId,
      workspaceId,
    });
    expect(mocked.consumePick.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.exchange.mock.invocationCallOrder[0]!,
    );
    expect(mocked.access).toHaveBeenCalledTimes(2);
    expect(mocked.access.mock.invocationCallOrder[1]).toBeLessThan(
      mocked.createChoose.mock.invocationCallOrder[0]!,
    );
    // Nothing is linked, and the token is neither stored nor proven against one installation.
    expect(mocked.verifyOwnership).not.toHaveBeenCalled();
    expect(JSON.stringify(mocked.createChoose.mock.calls)).not.toContain(dummyToken);
    expectNoPublication();
  });

  it("returns to onboarding for an onboarding pick", async () => {
    mocked.loadFlow.mockResolvedValue({ ...pickFlow, source: "onboarding" });
    const response = await GET(request());
    expect(response.headers.get("location")).toBe(
      "https://wallie.dev/w/acme/onboarding?github=choose&step=github",
    );
    expect(mocked.createChoose).toHaveBeenCalledWith(
      expect.objectContaining({ source: "onboarding" }),
    );
  });

  it("prevents replay: a pick lists installations once", async () => {
    mocked.consumePick.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await GET(request());
    expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=invalid_state");
    expect(mocked.exchange).toHaveBeenCalledOnce();
    expect(mocked.createChoose).toHaveBeenCalledOnce();
  });

  it.each([undefined, "", "a".repeat(1025)])(
    "rejects a missing or oversized code before consuming",
    async (code) => {
      expectRedirect(
        await GET(request({ code })),
        "/w/acme/workspace/integrations?github=invalid_state",
      );
      expect(mocked.consumePick).not.toHaveBeenCalled();
      expect(mocked.exchange).not.toHaveBeenCalled();
    },
  );

  it("rejects a pick phase on an install flow", async () => {
    mocked.loadFlow.mockResolvedValue({ ...pickFlow, kind: "install" });
    expectRedirect(await GET(request()), "/w/acme/workspace/integrations?github=invalid_state");
    expect(mocked.consumePick).not.toHaveBeenCalled();
  });

  it("rejects another user's pick and a pick whose cookie is missing", async () => {
    mocked.loadFlow.mockResolvedValue({ ...pickFlow, user_id: "other-user" });
    expectRedirect(await GET(request()), "/?github=invalid_state");
    expectRedirect(await GET(request({}, null)), "/?github=invalid_state");
    expect(mocked.consumePick).not.toHaveBeenCalled();
    expect(mocked.createChoose).not.toHaveBeenCalled();
  });

  it("rechecks manager access after OAuth before offering anything", async () => {
    mocked.access
      .mockResolvedValueOnce(access)
      .mockResolvedValueOnce({ ok: false, status: 403, error: "revoked" });
    expectRedirect(await GET(request()), "/?github=invalid_state");
    expect(mocked.listOwned).toHaveBeenCalledOnce();
    expect(mocked.createChoose).not.toHaveBeenCalled();
  });

  it("says so when GitHub lists nothing the user may link", async () => {
    mocked.listOwned.mockResolvedValue([]);
    expectRedirect(
      await GET(request()),
      "/w/acme/workspace/integrations?github=link_failed&reason=no_linkable_installations",
    );
    expect(mocked.createChoose).not.toHaveBeenCalled();
  });

  it.each([
    ["exchange", "authorization_failed"],
    ["listOwned", "github_unavailable"],
  ] as const)("reports %s failing with %s as a link failure", async (operation, reason) => {
    mocked[operation].mockRejectedValue(new GitHubConnectError(reason, `detail ${dummyToken}`));
    const response = await GET(request());
    expectRedirect(response, `/w/acme/workspace/integrations?github=link_failed&reason=${reason}`);
    expect(mocked.createChoose).not.toHaveBeenCalled();
    expectNoSecretsLogged();
  });
});
