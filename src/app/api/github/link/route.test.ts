import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const mocked = vi.hoisted(() => ({
  access: vi.fn(),
  authorizationUrl: vi.fn(),
  config: vi.fn(),
  createLinkFlow: vi.fn(),
  currentInstallations: vi.fn(),
  linkable: vi.fn(),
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
  createGitHubLinkFlow: mocked.createLinkFlow,
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));

import { GitHubConnectError } from "@/features/github/connect-errors";
import { githubInstallCookieName } from "@/features/github/state";
import { POST } from "./route";

const state = "s".repeat(43);
const codeChallenge = "c".repeat(43);
const userId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const authorizationUrl = "https://github.com/login/oauth/authorize?state=opaque";

function request({
  origin = "https://wallie.dev",
  fields = {},
}: { origin?: string | null; fields?: Record<string, string | undefined> } = {}) {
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
    },
  });
}

function expectNoFlow() {
  expect(mocked.createLinkFlow).not.toHaveBeenCalled();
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
    for (const attribute of ["HttpOnly", "Secure", "Path=/api/github", "SameSite=lax"]) {
      expect(cookie).toContain(attribute);
    }
    expect(cookie).toContain("Max-Age=600");
  });

  it.each([
    { ok: false, status: 403, error: "Only workspace owners and admins can manage this." },
    { ok: false, status: 401, error: "Sign in before managing workspace settings." },
    { ok: false, status: 404, error: "Workspace not found." },
  ])("refuses a caller without manager access ($status)", async (denied) => {
    mocked.access.mockResolvedValue(denied);

    const response = await POST(request());

    expect(response.status).toBe(denied.status);
    expect(await response.json()).toEqual({ error: denied.error });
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
  ])("rejects malformed input %o before checking access", async (fields) => {
    const response = await POST(request({ fields }));

    expect(response.status).toBe(400);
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
      "/w/acme/workspace/integrations?github=failed&reason=installation_not_visible",
    );
    expectNoFlow();
  });

  it("refuses when the workspace already uses a different installation", async () => {
    mocked.currentInstallations.mockResolvedValue({ data: [{ installation_id: 99 }], error: null });

    const response = await POST(request({ fields: { source: "onboarding" } }));

    expectReturn(
      response,
      "/w/acme/onboarding?github=failed&reason=workspace_has_other_installation&step=github",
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
      "/w/acme/workspace/integrations?github=failed&reason=authorization_failed",
    );

    mocked.createLinkFlow.mockRejectedValue(new Error("db said ghu_PRIVATE"));
    const unknownFailure = await POST(request());
    expectReturn(unknownFailure, "/w/acme/workspace/integrations?github=failed");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("ghu_PRIVATE");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("secret upstream detail");
  });
});
