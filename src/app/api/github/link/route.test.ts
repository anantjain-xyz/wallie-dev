import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const mocked = vi.hoisted(() => ({
  access: vi.fn(),
  authorizationUrl: vi.fn(),
  config: vi.fn(),
  choose: vi.fn(),
  createLinkFlow: vi.fn(),
  createPickFlow: vi.fn(),
  currentInstallations: vi.fn(),
  linkable: vi.fn(),
  loadFlow: vi.fn(),
}));

vi.mock("@/lib/app-url", () => ({ resolveAppOrigin: () => "https://wallie.dev" }));
vi.mock("@/features/github/config", () => ({ getGitHubConfigStatus: mocked.config }));
vi.mock("@/features/github/oauth", () => ({
  buildGitHubAuthorizationUrl: mocked.authorizationUrl,
}));
vi.mock("@/features/github/linkable-installations", () => ({
  loadLinkableGitHubInstallations: mocked.linkable,
}));
vi.mock("@/features/github/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/github/state")>()),
  chooseGitHubLinkInstallation: mocked.choose,
  createGitHubLinkFlow: mocked.createLinkFlow,
  createGitHubPickFlow: mocked.createPickFlow,
  loadGitHubInstallFlow: mocked.loadFlow,
}));
vi.mock("@/lib/secrets/crypto", () => ({ decryptSecretValue: () => verifier }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));

import { GitHubConnectError } from "@/features/github/connect-errors";
import { githubCodeChallenge, githubInstallCookieName } from "@/features/github/state";
import { POST } from "./route";

const state = "s".repeat(43);
const verifier = "v".repeat(43);
const codeChallenge = "c".repeat(43);
const userId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const authorizationUrl = "https://github.com/login/oauth/authorize?state=opaque";

function request({
  cookie = null,
  origin = "https://wallie.dev",
  fields = {},
}: {
  cookie?: string | null;
  origin?: string | null;
  fields?: Record<string, string | undefined>;
} = {}) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries({ installationId: "71", workspaceId, ...fields })) {
    if (value !== undefined) body.set(key, value);
  }
  return new Request("https://wallie.dev/api/github/link", {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(origin ? { Origin: origin } : {}),
      ...(cookie ? { Cookie: `${githubInstallCookieName}=${cookie}` } : {}),
    },
  });
}

function expectGitHubRedirect(response: Response, expectedState: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(authorizationUrl);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(cookie).toContain(`${githubInstallCookieName}=${expectedState}`);
  for (const attribute of ["HttpOnly", "Secure", "Path=/", "SameSite=lax"]) {
    expect(cookie).toContain(attribute);
  }
}

function expectNoFlow() {
  expect(mocked.createLinkFlow).not.toHaveBeenCalled();
  expect(mocked.createPickFlow).not.toHaveBeenCalled();
  expect(mocked.choose).not.toHaveBeenCalled();
  expect(mocked.authorizationUrl).not.toHaveBeenCalled();
}

function expectReturn(response: Response, target: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(`https://wallie.dev${target}`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(cookie).toContain(`${githubInstallCookieName}=;`);
  expect(cookie).toContain("Max-Age=0");
}

let errorLog: MockInstance<typeof console.error>;

beforeEach(() => {
  vi.resetAllMocks();
  errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocked.config.mockReturnValue({ missingAppKeys: [] });
  mocked.currentInstallations.mockResolvedValue({ data: [], error: null });
  mocked.access.mockResolvedValue({
    ok: true,
    context: {
      supabase: {
        from: (table: string) => {
          expect(table).toBe("github_installations");
          return {
            select: (columns: string) => {
              expect(columns).toBe("installation_id");
              return {
                eq: (column: string, value: string) => {
                  expect([column, value]).toEqual(["workspace_id", workspaceId]);
                  return mocked.currentInstallations();
                },
              };
            },
          };
        },
      },
      user: { id: userId },
      workspace: { id: workspaceId, slug: "acme" },
    },
  });
  mocked.linkable.mockResolvedValue([
    { installationId: 71, targetName: "acme", targetType: "Organization", workspaceNames: ["A"] },
  ]);
  mocked.createLinkFlow.mockResolvedValue({ codeChallenge, state });
  mocked.createPickFlow.mockResolvedValue({ codeChallenge, state });
  mocked.loadFlow.mockResolvedValue(null);
  mocked.choose.mockResolvedValue(false);
  mocked.authorizationUrl.mockReturnValue(authorizationUrl);
});

describe("POST /api/github/link", () => {
  it.each([
    ["settings", undefined],
    ["onboarding", "onboarding"],
  ])("starts the OAuth proof for a manager's visible installation (%s)", async (source, field) => {
    const response = await POST(request({ fields: { source: field } }));

    expect(mocked.access).toHaveBeenCalledExactlyOnceWith(workspaceId, { requireManager: true });
    expect(mocked.linkable).toHaveBeenCalledExactlyOnceWith(workspaceId);
    expect(mocked.createLinkFlow).toHaveBeenCalledExactlyOnceWith({
      installationId: 71,
      source,
      userId,
      workspaceId,
    });
    expect(mocked.authorizationUrl).toHaveBeenCalledExactlyOnceWith({ codeChallenge, state });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(authorizationUrl);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${githubInstallCookieName}=${state}`);
    for (const attribute of ["HttpOnly", "Secure", "Path=/", "SameSite=lax"]) {
      expect(cookie).toContain(attribute);
    }
    expect(cookie).toContain("Max-Age=600");
  });

  it.each([
    { status: 403, location: "/?github=not_allowed" },
    { status: 401, location: "/login?next=%2F" },
    { status: 404, location: "/?github=invalid_state" },
  ])("refuses a caller without manager access ($status)", async ({ status, location }) => {
    mocked.access.mockResolvedValue({ ok: false, status, error: "Refused." });

    const response = await POST(request());

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`https://wallie.dev${location}`);
    expect(mocked.linkable).not.toHaveBeenCalled();
    expectNoFlow();
  });

  it.each([null, "https://attacker.invalid", "https://wallie.dev.attacker.invalid"])(
    "refuses a cross-site form post (origin %s) before any flow starts",
    async (origin) => {
      const response = await POST(request({ origin }));

      expect(response.status).toBe(403);
      expect(mocked.access).not.toHaveBeenCalled();
      expectNoFlow();
    },
  );

  it.each([
    { installationId: undefined },
    { installationId: "" },
    { installationId: "0" },
    { installationId: "-71" },
    { installationId: "71.5" },
    { installationId: "071" },
    { installationId: "9".repeat(17) },
    { installationId: "71&installationId=72" },
    { workspaceId: "not-a-uuid" },
    { source: "elsewhere" },
    { intent: "pick" },
    { intent: "elsewhere", installationId: undefined },
    { intent: "link", installationId: undefined },
  ])("rejects malformed input %o before checking access", async (fields) => {
    const response = await POST(request({ fields }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://wallie.dev/?github=invalid_state");
    expect(mocked.access).not.toHaveBeenCalled();
    expectNoFlow();
  });

  it("never trusts a posted installation the user cannot already see in Wallie", async () => {
    mocked.linkable.mockResolvedValue([
      { installationId: 72, targetName: "other", targetType: "User", workspaceNames: ["B"] },
    ]);

    const response = await POST(request());

    expectReturn(
      response,
      "/w/acme/workspace/integrations?github=link_failed&reason=installation_not_visible",
    );
    expectNoFlow();
  });

  it("refuses when the workspace already uses a different installation", async () => {
    mocked.currentInstallations.mockResolvedValue({ data: [{ installation_id: 99 }], error: null });

    const response = await POST(request({ fields: { source: "onboarding" } }));

    expectReturn(
      response,
      "/w/acme/onboarding?github=link_failed&reason=workspace_has_other_installation&step=github",
    );
    expect(mocked.linkable).not.toHaveBeenCalled();
    expectNoFlow();
  });

  it("returns to the page with config_missing when the GitHub App is not configured", async () => {
    mocked.config.mockReturnValue({ missingAppKeys: ["GITHUB_APP_ID"] });

    const response = await POST(request());

    expectReturn(response, "/w/acme/workspace/integrations?github=config_missing");
    expectNoFlow();
  });

  it("returns only a fixed reason code when starting the flow fails", async () => {
    mocked.authorizationUrl.mockImplementation(() => {
      throw new GitHubConnectError("authorization_failed", "secret upstream detail");
    });

    const authorizationFailure = await POST(request());
    expectReturn(
      authorizationFailure,
      "/w/acme/workspace/integrations?github=link_failed&reason=authorization_failed",
    );

    mocked.createLinkFlow.mockRejectedValue(new Error("db said ghu_PRIVATE"));
    const unknownFailure = await POST(request());
    expectReturn(unknownFailure, "/w/acme/workspace/integrations?github=link_failed");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("ghu_PRIVATE");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("secret upstream detail");
  });
});

describe("POST /api/github/link with intent=pick (Find on GitHub)", () => {
  const pick = { installationId: undefined, intent: "pick" };

  it("starts an OAuth flow that links nothing, for a manager's unlinked workspace", async () => {
    const response = await POST(request({ fields: { ...pick, source: "onboarding" } }));

    expect(mocked.access).toHaveBeenCalledExactlyOnceWith(workspaceId, { requireManager: true });
    expect(mocked.createPickFlow).toHaveBeenCalledExactlyOnceWith({
      source: "onboarding",
      userId,
      workspaceId,
    });
    expect(mocked.authorizationUrl).toHaveBeenCalledExactlyOnceWith({ codeChallenge, state });
    expectGitHubRedirect(response, state);
    expect(mocked.linkable).not.toHaveBeenCalled();
    expect(mocked.createLinkFlow).not.toHaveBeenCalled();
  });

  it("refuses a workspace that already has an installation", async () => {
    mocked.currentInstallations.mockResolvedValue({ data: [{ installation_id: 71 }], error: null });

    const response = await POST(request({ fields: pick }));

    expectReturn(
      response,
      "/w/acme/workspace/integrations?github=link_failed&reason=workspace_has_other_installation",
    );
    expectNoFlow();
  });

  it("refuses a non-manager and a cross-site post", async () => {
    mocked.access.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    expect((await POST(request({ fields: pick }))).headers.get("location")).toBe(
      "https://wallie.dev/?github=not_allowed",
    );
    expect((await POST(request({ fields: pick, origin: "https://attacker.invalid" }))).status).toBe(
      403,
    );
    expectNoFlow();
  });
});

describe("POST /api/github/link choosing from GitHub's list", () => {
  const cookieState = "k".repeat(43);
  const chooseFlow = {
    state_hash: "hash-of-choose-state",
    user_id: userId,
    workspace_id: workspaceId,
    encrypted_code_verifier: "encrypted-verifier",
    expires_at: "2099-01-01T00:00:00Z",
    kind: "link",
    phase: "choose",
    installation_id: null,
    installation_choices: [{ id: 71, login: "acme", type: "Organization" }],
    source: "settings",
  };

  beforeEach(() => {
    // Installation 71 is in no other workspace of the user: only GitHub listed it.
    mocked.linkable.mockResolvedValue([]);
    mocked.loadFlow.mockResolvedValue({ ...chooseFlow });
    mocked.choose.mockResolvedValue(true);
  });

  it("moves this browser's choose flow to authorize and sends the user to prove ownership", async () => {
    const response = await POST(request({ cookie: cookieState }));

    expect(mocked.loadFlow).toHaveBeenCalledExactlyOnceWith(cookieState, userId);
    expect(mocked.choose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ phase: "choose" }),
      71,
    );
    expect(mocked.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
      codeChallenge: githubCodeChallenge(verifier),
      state: cookieState,
    });
    expectGitHubRedirect(response, cookieState);
    expect(mocked.createLinkFlow).not.toHaveBeenCalled();
    expect(mocked.linkable).not.toHaveBeenCalled();
  });

  it("refuses another user's choose flow (the cookie loads nothing for this user)", async () => {
    mocked.loadFlow.mockImplementation(async (_state: string, forUser: string) =>
      forUser === "someone-else" ? { ...chooseFlow, user_id: "someone-else" } : null,
    );

    const response = await POST(request({ cookie: cookieState }));

    expect(mocked.loadFlow).toHaveBeenCalledWith(cookieState, userId);
    expectReturn(
      response,
      "/w/acme/workspace/integrations?github=link_failed&reason=installation_not_visible",
    );
    expectNoFlow();
  });

  it("refuses an expired choose flow", async () => {
    // loadGitHubInstallFlow filters on expires_at, so an expired flow loads as null.
    mocked.loadFlow.mockResolvedValue(null);

    expectReturn(
      await POST(request({ cookie: cookieState })),
      "/w/acme/workspace/integrations?github=link_failed&reason=installation_not_visible",
    );
    expectNoFlow();
  });

  it("refuses a flow that expires or is used between loading and choosing", async () => {
    mocked.choose.mockResolvedValue(false);

    expectReturn(
      await POST(request({ cookie: cookieState })),
      "/w/acme/workspace/integrations?github=link_failed&reason=installation_not_visible",
    );
    expect(mocked.authorizationUrl).not.toHaveBeenCalled();
    expect(mocked.createLinkFlow).not.toHaveBeenCalled();
  });

  it("refuses an installation GitHub did not list as owned (not owned, or suspended)", async () => {
    // The real chooseGitHubLinkInstallation refuses ids outside the flow's choices;
    // the listing left out installations the user does not own and suspended ones.
    mocked.choose.mockImplementation(async (_flow: unknown, id: number) => id === 71);

    expectReturn(
      await POST(request({ cookie: cookieState, fields: { installationId: "72" } })),
      "/w/acme/workspace/integrations?github=link_failed&reason=installation_not_visible",
    );
    expect(mocked.choose).toHaveBeenCalledWith(expect.anything(), 72);
    expect(mocked.authorizationUrl).not.toHaveBeenCalled();
  });

  it.each([
    { phase: "pick", installation_choices: null },
    { phase: "authorize", installation_id: 71, installation_choices: null },
    { kind: "install" },
    { workspace_id: "33333333-3333-4333-8333-333333333333" },
  ])("ignores a cookie flow that is not this workspace's choose flow (%o)", async (overrides) => {
    mocked.loadFlow.mockResolvedValue({ ...chooseFlow, ...overrides });

    expectReturn(
      await POST(request({ cookie: cookieState })),
      "/w/acme/workspace/integrations?github=link_failed&reason=installation_not_visible",
    );
    expect(mocked.choose).not.toHaveBeenCalled();
  });

  it("does not look up a malformed cookie", async () => {
    await POST(request({ cookie: "not-a-state" }));
    expect(mocked.loadFlow).not.toHaveBeenCalled();
  });

  it("still refuses when the workspace took an installation meanwhile", async () => {
    mocked.currentInstallations.mockResolvedValue({ data: [{ installation_id: 99 }], error: null });

    expectReturn(
      await POST(request({ cookie: cookieState })),
      "/w/acme/workspace/integrations?github=link_failed&reason=workspace_has_other_installation",
    );
    expect(mocked.loadFlow).not.toHaveBeenCalled();
    expectNoFlow();
  });

  it("falls back to installations from the user's other workspaces", async () => {
    mocked.choose.mockResolvedValue(false);
    mocked.linkable.mockResolvedValue([
      { installationId: 71, targetName: "acme", targetType: "Organization", workspaceNames: ["A"] },
    ]);

    expectGitHubRedirect(await POST(request({ cookie: cookieState })), state);
    expect(mocked.createLinkFlow).toHaveBeenCalledOnce();
  });
});
