import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GitHubConnectError,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import {
  buildGitHubAuthorizationUrl,
  exchangeGitHubAuthorizationCode,
  listGitHubInstallationsUserCanLink,
  verifyGitHubInstallationOwnership,
} from "@/features/github/oauth";

const testEnv = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_CLIENT_ID: "Iv1.audit-client",
  GITHUB_APP_CLIENT_SECRET: "audit-client-secret",
  NEXT_PUBLIC_APP_URL: "https://wallie.dev/nested?ignored=yes#fragment",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "supabase-publishable-key",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "secret-key",
  WALLIE_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};
const token = "ghu_audit-user-token";
const codeVerifier = "a".repeat(43);
const codeChallenge = "b".repeat(43);
const fetchMock = vi.fn<typeof fetch>();
const authorizationError = "GitHub authorization could not be completed. Start connecting again.";
const ownershipError = "GitHub installation ownership could not be verified.";

/** Rejects with only the fixed message and a reason code, never upstream detail. */
async function expectConnectFailure(
  promise: Promise<unknown>,
  message: string,
  reason: GitHubConnectFailureReason,
) {
  await expect(promise).rejects.toThrow(new GitHubConnectError(reason, message));
  await expect(promise).rejects.toMatchObject({ message, reason });
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function installation(overrides: Record<string, unknown> = {}) {
  return {
    id: 71,
    app_id: 12345,
    account: { id: 10, login: "personal-owner", type: "User" },
    target_type: "User",
    suspended_at: null,
    ...overrides,
  };
}

function organizationInstallation(overrides: Record<string, unknown> = {}) {
  return installation({
    account: { id: 20, login: "example-org", type: "Organization" },
    target_type: "Organization",
    ...overrides,
  });
}

function membership(overrides: Record<string, unknown> = {}) {
  return {
    role: "admin",
    state: "active",
    organization: { id: 20 },
    user: { id: 10 },
    ...overrides,
  };
}

function userThenInstallations(installations: unknown[], totalCount = installations.length) {
  fetchMock.mockResolvedValueOnce(json({ id: 10, type: "User" }));
  fetchMock.mockResolvedValueOnce(json({ installations, total_count: totalCount }));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GitHub OAuth authorization", () => {
  it("uses the configured canonical callback with state and S256 PKCE", () => {
    const state = "signed-state+with&characters";
    const url = new URL(buildGitHubAuthorizationUrl({ state, codeChallenge }, testEnv));
    expect(url.origin).toBe("https://github.com");
    expect(url.pathname).toBe("/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: testEnv.GITHUB_APP_CLIENT_ID,
      redirect_uri: "https://wallie.dev/api/github/callback",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });
    expect(url.toString()).not.toContain(testEnv.GITHUB_APP_CLIENT_SECRET);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { state: "", codeChallenge },
    { state: "a".repeat(4097), codeChallenge },
    { state: "state", codeChallenge: "too-short" },
    { state: "state", codeChallenge: "+".repeat(43) },
  ])("rejects invalid state/PKCE data without starting authorization", (request) => {
    expect(() => buildGitHubAuthorizationUrl(request, testEnv)).toThrow(authorizationError);
  });

  it.each(["GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_ID"])(
    "requires configured %s",
    (key) => {
      expect(() =>
        buildGitHubAuthorizationUrl({ state: "state", codeChallenge }, { ...testEnv, [key]: "" }),
      ).toThrow("GitHub OAuth is not configured.");
    },
  );

  it.each(["not-a-number", "0", "-1", "1.2", "9007199254740992"])(
    "rejects invalid configured App ID %s",
    (appId) => {
      expect(() =>
        buildGitHubAuthorizationUrl(
          { state: "state", codeChallenge },
          { ...testEnv, GITHUB_APP_ID: appId },
        ),
      ).toThrow("GitHub OAuth is not configured.");
    },
  );
});

describe("GitHub OAuth code exchange", () => {
  it("exchanges the code using a form POST and returns only the access token", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        access_token: token,
        token_type: "bearer",
        refresh_token: "discard-this-refresh-token",
      }),
    );
    const code = "code+with&special=characters";
    await expect(exchangeGitHubAuthorizationCode({ code, codeVerifier }, testEnv)).resolves.toBe(
      token,
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://github.com/login/oauth/access_token");
    expect(init).toMatchObject({
      method: "POST",
      cache: "no-store",
      redirect: "error",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
      client_id: testEnv.GITHUB_APP_CLIENT_ID,
      client_secret: testEnv.GITHUB_APP_CLIENT_SECRET,
      redirect_uri: "https://wallie.dev/api/github/callback",
      code,
      code_verifier: codeVerifier,
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    null,
    [],
    {},
    { access_token: token },
    { access_token: token, token_type: "basic" },
    { access_token: "", token_type: "bearer" },
    { access_token: 123, token_type: "bearer" },
    { access_token: "a\r\nAuthorization: other", token_type: "bearer" },
    { access_token: "a".repeat(8193), token_type: "bearer" },
    { access_token: token, token_type: "bearer", error: "bad_verification_code" },
    { error: "bad_verification_code", error_description: "secret provider diagnostic" },
  ])("fails closed on an invalid token response", async (body) => {
    fetchMock.mockResolvedValueOnce(json(body));
    await expectConnectFailure(
      exchangeGitHubAuthorizationCode({ code: "code", codeVerifier }, testEnv),
      authorizationError,
      "authorization_failed",
    );
  });

  it.each([
    [301, "authorization_failed"],
    [400, "authorization_failed"],
    [401, "authorization_failed"],
    [403, "authorization_failed"],
    [429, "github_unavailable"],
    [500, "github_unavailable"],
    [503, "github_unavailable"],
  ] as const)("rejects HTTP %s without leaking provider details (%s)", async (status, reason) => {
    fetchMock.mockResolvedValueOnce(
      json({ error: `${token} ${testEnv.GITHUB_APP_CLIENT_SECRET}` }, status),
    );
    await expectConnectFailure(
      exchangeGitHubAuthorizationCode({ code: "code", codeVerifier }, testEnv),
      authorizationError,
      reason,
    );
  });

  it("does not expose token-bearing fetch exceptions or log them", async () => {
    const log = vi.spyOn(console, "error");
    fetchMock.mockRejectedValueOnce(
      new Error(`request failed: ${testEnv.GITHUB_APP_CLIENT_SECRET} ${token}`),
    );
    await expectConnectFailure(
      exchangeGitHubAuthorizationCode({ code: "code", codeVerifier }, testEnv),
      authorizationError,
      "github_unavailable",
    );
    expect(log).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON", async () => {
    fetchMock.mockResolvedValueOnce(new Response("not JSON"));
    await expect(
      exchangeGitHubAuthorizationCode({ code: "code", codeVerifier }, testEnv),
    ).rejects.toThrow(authorizationError);
  });

  it("bounds network requests and returns a generic timeout failure", async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    fetchMock.mockImplementation(
      async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error(`timeout ${token}`)), {
            once: true,
          });
        }),
    );
    const result = exchangeGitHubAuthorizationCode({ code: "code", codeVerifier }, testEnv);
    controller.abort();
    await expectConnectFailure(result, authorizationError, "github_unavailable");
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  it.each([
    { code: "", codeVerifier },
    { code: " ", codeVerifier },
    { code: "a".repeat(4097), codeVerifier },
    { code: "code", codeVerifier: "short" },
    { code: "code", codeVerifier: "a".repeat(129) },
    { code: "code", codeVerifier: "+".repeat(43) },
  ])("rejects invalid exchange inputs before a network request", async (request) => {
    await expectConnectFailure(
      exchangeGitHubAuthorizationCode(request, testEnv),
      authorizationError,
      "authorization_failed",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GitHub installation ownership", () => {
  it("accepts the authenticated user's personal installation", async () => {
    userThenInstallations([installation()]);
    await expect(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
    ).resolves.toBeUndefined();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/user",
      "https://api.github.com/user/installations?per_page=100&page=1",
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({
        method: "GET",
        cache: "no-store",
        redirect: "error",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2026-03-10",
        },
      });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("rejects an inaccessible/arbitrary installation even if the user owns another", async () => {
    userThenInstallations([installation()]);
    await expectConnectFailure(
      verifyGitHubInstallationOwnership({ installationId: 9999, token }, testEnv),
      ownershipError,
      "installation_not_visible",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects an accessible personal installation belonging to someone else", async () => {
    userThenInstallations([
      installation({ account: { id: 99, login: "someone-else", type: "User" } }),
    ]);
    await expectConnectFailure(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
      ownershipError,
      "not_account_owner",
    );
  });

  it.each([
    [{ app_id: 999 }, "wrong_app"],
    [{ suspended_at: "2026-01-01T00:00:00Z" }, "installation_suspended"],
    [{ target_type: "Organization" }, "unsupported_account"],
    [
      { target_type: "Enterprise", account: { id: 10, login: "enterprise", type: "Enterprise" } },
      "unsupported_account",
    ],
  ] as const)(
    "rejects app mismatch, suspension, and unsupported target types (%o: %s)",
    async (overrides, reason) => {
      userThenInstallations([installation(overrides)]);
      await expectConnectFailure(
        verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
        ownershipError,
        reason,
      );
    },
  );

  it("accepts an active organization owner and verifies membership identity", async () => {
    userThenInstallations([organizationInstallation()]);
    fetchMock.mockResolvedValueOnce(json(membership()));
    await expect(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
    ).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      "https://api.github.com/user/memberships/orgs/example-org",
    );
  });

  it.each([
    { role: "member" },
    { role: "billing_manager" },
    { state: "pending" },
    { state: "inactive" },
    { organization: { id: 99 } },
    { user: { id: 99 } },
    { user: null },
    { role: undefined },
  ])(
    "rejects ordinary members, pending owners, and invalid membership bodies",
    async (overrides) => {
      userThenInstallations([organizationInstallation()]);
      fetchMock.mockResolvedValueOnce(json(membership(overrides)));
      await expectConnectFailure(
        verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
        ownershipError,
        "not_org_admin",
      );
    },
  );

  it.each(["../other", "..", "org?token=stolen", "org/#fragment", "https://attacker.invalid"])(
    "rejects an invalid organization login without using it as an endpoint: %s",
    async (login) => {
      userThenInstallations([
        organizationInstallation({ account: { id: 20, type: "Organization", login } }),
      ]);
      await expect(
        verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
      ).rejects.toThrow(ownershipError);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("paginates on the fixed API origin without following an arbitrary Link URL", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => installation({ id: index + 1000 }));
    fetchMock.mockResolvedValueOnce(json({ id: 10, type: "User" }));
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { total_count: 101, installations: firstPage },
        { headers: { Link: '<https://attacker.invalid/steal>; rel="next"' } },
      ),
    );
    fetchMock.mockResolvedValueOnce(json({ total_count: 101, installations: [installation()] }));
    await expect(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
    ).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      "https://api.github.com/user/installations?per_page=100&page=2",
    );
    expect(
      fetchMock.mock.calls.every(([url]) => String(url).startsWith("https://api.github.com/")),
    ).toBe(true);
  });

  it("fails closed when the bounded installation pagination is exhausted", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => installation({ id: index + 1000 }));
    fetchMock.mockResolvedValueOnce(json({ id: 10, type: "User" }));
    fetchMock.mockImplementation(async () =>
      json({ total_count: 10001, installations: firstPage }),
    );
    await expectConnectFailure(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
      ownershipError,
      "installation_not_visible",
    );
    expect(fetchMock).toHaveBeenCalledTimes(101);
  });

  it.each([null, [], {}, { id: "10", type: "User" }, { id: 10, type: "Bot" }])(
    "rejects malformed authenticated user data",
    async (body) => {
      fetchMock.mockResolvedValueOnce(json(body));
      await expectConnectFailure(
        verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
        ownershipError,
        "authorization_failed",
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    null,
    [],
    {},
    { total_count: 1, installations: [null] },
    { total_count: "1", installations: [installation()] },
    { total_count: 1, installations: [installation({ suspended_at: undefined })] },
    { total_count: 1, installations: [installation({ account: null })] },
    { total_count: 1, installations: [installation({ id: "71" })] },
  ])("rejects malformed installation data", async (body) => {
    fetchMock.mockResolvedValueOnce(json({ id: 10, type: "User" }));
    fetchMock.mockResolvedValueOnce(json(body));
    await expect(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
    ).rejects.toThrow(ownershipError);
  });

  it.each([
    [301, "not_org_admin"],
    [401, "not_org_admin"],
    [403, "not_org_admin"],
    [404, "not_org_admin"],
    [429, "github_unavailable"],
    [500, "github_unavailable"],
  ] as const)("fails closed on membership HTTP %s (%s)", async (status, reason) => {
    userThenInstallations([organizationInstallation()]);
    fetchMock.mockResolvedValueOnce(json({ message: `provider token: ${token}` }, status));
    await expectConnectFailure(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
      ownershipError,
      reason,
    );
  });

  it.each<Record<string, string>>([{ "x-ratelimit-remaining": "0" }, { "retry-after": "60" }])(
    "reports a rate limit sent as 403 with %j as an outage",
    async (headers) => {
      userThenInstallations([organizationInstallation()]);
      fetchMock.mockResolvedValueOnce(Response.json({}, { headers, status: 403 }));
      await expectConnectFailure(
        verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
        ownershipError,
        "github_unavailable",
      );
    },
  );

  it.each([
    [401, "authorization_failed"],
    [502, "github_unavailable"],
  ] as const)("classifies HTTP %s from the user endpoint as %s", async (status, reason) => {
    fetchMock.mockResolvedValueOnce(json({ message: `provider token: ${token}` }, status));
    await expectConnectFailure(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
      ownershipError,
      reason,
    );
  });

  it("does not expose token-bearing network exceptions", async () => {
    fetchMock.mockRejectedValueOnce(new Error(`Authorization: Bearer ${token}`));
    await expectConnectFailure(
      verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv),
      ownershipError,
      "github_unavailable",
    );
  });

  it("applies a total verification deadline as well as a request deadline", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    userThenInstallations([installation()]);
    await verifyGitHubInstallationOwnership({ installationId: 71, token }, testEnv);
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects unsafe installation ID %s before network access",
    async (installationId) => {
      await expectConnectFailure(
        verifyGitHubInstallationOwnership({ installationId, token }, testEnv),
        ownershipError,
        "authorization_failed",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(["", "token with spaces", "token\r\nInjected: header"])(
    "rejects invalid token inputs before building a header",
    async (invalidToken) => {
      await expect(
        verifyGitHubInstallationOwnership({ installationId: 71, token: invalidToken }, testEnv),
      ).rejects.toThrow(ownershipError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("GitHub installations the user can link", () => {
  it("lists only installations of this App that the user owns or administers", async () => {
    userThenInstallations([
      installation({ id: 71 }),
      installation({ id: 72, app_id: 999 }),
      installation({ id: 73, suspended_at: "2026-01-01T00:00:00Z" }),
      installation({ id: 74, account: { id: 99, login: "someone-else", type: "User" } }),
      organizationInstallation({ id: 75 }),
      organizationInstallation({
        id: 76,
        account: { id: 30, login: "member-only-org", type: "Organization" },
      }),
      installation({ id: 77, target_type: "Organization" }),
    ]);
    fetchMock.mockResolvedValueOnce(json(membership()));
    fetchMock.mockResolvedValueOnce(json(membership({ role: "member", organization: { id: 30 } })));

    await expect(listGitHubInstallationsUserCanLink({ token }, testEnv)).resolves.toEqual([
      { installationId: 71, targetName: "personal-owner", targetType: "User" },
      { installationId: 75, targetName: "example-org", targetType: "Organization" },
    ]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/user",
      "https://api.github.com/user/installations?per_page=100&page=1",
      "https://api.github.com/user/memberships/orgs/example-org",
      "https://api.github.com/user/memberships/orgs/member-only-org",
    ]);
  });

  it("returns an empty list when the user may link nothing", async () => {
    userThenInstallations([installation({ suspended_at: "2026-01-01T00:00:00Z" })]);
    await expect(listGitHubInstallationsUserCanLink({ token }, testEnv)).resolves.toEqual([]);
  });

  it("skips an organization whose membership GitHub refuses to show", async () => {
    userThenInstallations([organizationInstallation(), installation({ id: 72 })]);
    fetchMock.mockResolvedValueOnce(json({ message: `provider token: ${token}` }, 404));
    await expect(listGitHubInstallationsUserCanLink({ token }, testEnv)).resolves.toEqual([
      { installationId: 72, targetName: "personal-owner", targetType: "User" },
    ]);
  });

  it.each([429, 500])(
    "fails the whole list instead of returning part of it when GitHub answers %s",
    async (status) => {
      userThenInstallations([installation(), organizationInstallation({ id: 72 })]);
      fetchMock.mockResolvedValueOnce(json({ message: `provider token: ${token}` }, status));
      await expectConnectFailure(
        listGitHubInstallationsUserCanLink({ token }, testEnv),
        ownershipError,
        "github_unavailable",
      );
    },
  );

  it("paginates on the fixed API origin and stops at 100 installations", async () => {
    const page = (start: number) =>
      Array.from({ length: 100 }, (_, index) => installation({ id: start + index }));
    fetchMock.mockResolvedValueOnce(json({ id: 10, type: "User" }));
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { total_count: 250, installations: [installation({ app_id: 999 }), ...page(1).slice(1)] },
        { headers: { Link: '<https://attacker.invalid/steal>; rel="next"' } },
      ),
    );
    fetchMock.mockResolvedValueOnce(json({ total_count: 250, installations: page(101) }));

    const owned = await listGitHubInstallationsUserCanLink({ token }, testEnv);

    expect(owned).toHaveLength(100);
    expect(owned[0]?.installationId).toBe(2);
    expect(owned.at(-1)?.installationId).toBe(101);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/user",
      "https://api.github.com/user/installations?per_page=100&page=1",
      "https://api.github.com/user/installations?per_page=100&page=2",
    ]);
  });

  it.each([
    [{ id: "10", type: "User" }, "authorization_failed"],
    [{ message: `provider token: ${token}` }, "authorization_failed"],
  ] as const)("fails closed on a malformed user (%o)", async (body, reason) => {
    fetchMock.mockResolvedValueOnce(json(body));
    await expectConnectFailure(
      listGitHubInstallationsUserCanLink({ token }, testEnv),
      ownershipError,
      reason,
    );
  });

  it("does not expose token-bearing network exceptions", async () => {
    fetchMock.mockRejectedValueOnce(new Error(`Authorization: Bearer ${token}`));
    await expectConnectFailure(
      listGitHubInstallationsUserCanLink({ token }, testEnv),
      ownershipError,
      "github_unavailable",
    );
  });

  it.each(["", "token with spaces", "token\r\nInjected: header"])(
    "rejects invalid token inputs before building a header",
    async (invalidToken) => {
      await expect(
        listGitHubInstallationsUserCanLink({ token: invalidToken }, testEnv),
      ).rejects.toThrow(ownershipError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
