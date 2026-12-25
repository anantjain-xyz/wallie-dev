import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  access: vi.fn(),
  admin: vi.fn(),
  currentInstallations: vi.fn(),
  linkable: vi.fn(),
  sync: vi.fn(),
  upsert: vi.fn(),
  user: vi.fn(),
}));
vi.mock("@/features/github/linkable-installations", () => ({
  loadLinkableGitHubInstallations: mocked.linkable,
}));
vi.mock("@/features/github/service", () => ({
  syncGitHubRepositoriesForWorkspace: mocked.sync,
  upsertGitHubInstallationForWorkspace: mocked.upsert,
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.user }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));

import {
  GITHUB_CONNECT_FAILURE_REASONS,
  GitHubConnectError,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import { githubReturnFeedback } from "@/features/github/connection-presentation";
import {
  createGitHubInstallFlow,
  createGitHubLinkFlow,
  createGitHubPickFlow,
  githubInstallCookieName,
} from "@/features/github/state";
import { GET } from "./callback/route";
import { POST } from "./link/route";

const appUrl = "https://wallie.example";
const starter = "11111111-1111-4111-8111-111111111111";
const otherUser = "33333333-3333-4333-8333-333333333333";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const installationId = 71;
/** Must never reach a URL or a log line. */
const secret = "SECRET-provider-text";
const oauthCode = "SECRET-oauth-code";
const userToken = "SECRET-user-token";

type Row = Record<string, unknown>;
let flows: Row[];
let manager: boolean;

/** An in-memory github_install_flows table that applies every filter, one statement at a time. */
function adminClient() {
  return {
    from: (table: string) => {
      let run = (matches: Row[]) => matches;
      const filters: ((row: Row) => boolean)[] = [];
      const execute = () => {
        const rows = table === "github_install_flows" ? flows : [];
        const matches = run(rows.filter((row) => filters.every((filter) => filter(row))));
        return { data: matches[0] ? { ...matches[0] } : null, error: null };
      };
      const where = (test: (row: Row) => boolean) => {
        filters.push(test);
        return query;
      };
      const query = {
        delete: () => {
          run = (matches) => {
            flows = flows.filter((row) => !matches.includes(row));
            return matches;
          };
          return query;
        },
        insert: (values: Row) => {
          run = () => {
            flows.push({ installation_choices: null, installation_id: null, ...values });
            return [];
          };
          return query;
        },
        select: () => query,
        update: (values: Row) => {
          run = (matches) => matches.map((row) => Object.assign(row, values));
          return query;
        },
        eq: (column: string, value: unknown) => where((row) => row[column] === value),
        neq: (column: string, value: unknown) => where((row) => row[column] !== value),
        gt: (column: string, value: string) => where((row) => String(row[column]) > value),
        lt: (column: string, value: string) => where((row) => String(row[column]) < value),
        maybeSingle: async () => execute(),
        then: (settle: (result: ReturnType<typeof execute>) => unknown) =>
          Promise.resolve().then(execute).then(settle),
      };
      return query;
    },
  };
}

type GitHubAnswer = { body?: unknown; status?: number } | "network error";
const installation = {
  id: installationId,
  app_id: 123,
  account: { id: 5, login: "acme", type: "Organization" },
  suspended_at: null as string | null,
  target_type: "Organization",
};
const healthy = {
  exchange: { body: { access_token: userToken, token_type: "bearer" } } as GitHubAnswer,
  user: { body: { id: 9, type: "User" } } as GitHubAnswer,
  installations: { body: { total_count: 1, installations: [installation] } } as GitHubAnswer,
  membership: {
    body: { role: "admin", state: "active", organization: { id: 5 }, user: { id: 9 } },
  } as GitHubAnswer,
};
type GitHub = typeof healthy;

function stubGitHub(answers: GitHub, onExchange = () => {}) {
  vi.stubGlobal("fetch", async (input: string) => {
    const { hostname, pathname } = new URL(input);
    if (hostname === "github.com") onExchange();
    const answer =
      hostname === "github.com"
        ? answers.exchange
        : pathname === "/user"
          ? answers.user
          : pathname === "/user/installations"
            ? answers.installations
            : answers.membership;
    if (answer === "network error") throw new TypeError(`fetch failed: ${secret}`);
    return Response.json(answer.body ?? { message: secret }, { status: answer.status ?? 200 });
  });
}

function callback(state: string, cookie: string | null, params: Record<string, string>) {
  const url = new URL("/api/github/callback", appUrl);
  url.search = new URLSearchParams({ state, ...params }).toString();
  return GET(
    new NextRequest(url, {
      headers: cookie === null ? {} : { Cookie: `${githubInstallCookieName}=${cookie}` },
    }),
  );
}

/** What the browser is sent back to: the page's status and reason, or GitHub itself. */
function destination(response: Response) {
  const url = new URL(response.headers.get("location") ?? "");
  return {
    href: url.href,
    origin: url.origin,
    reason: url.searchParams.get("reason"),
    status: url.searchParams.get("github"),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const [key, value] of Object.entries({
    GITHUB_APP_CLIENT_ID: "client",
    GITHUB_APP_CLIENT_SECRET: secret,
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: "unused",
    NEXT_PUBLIC_APP_URL: appUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "synthetic-service-key",
    WALLIE_DEPLOY_ENV: "development",
    WALLIE_ENCRYPTION_KEY: "a".repeat(64),
  }))
    vi.stubEnv(key, value);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  reset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function reset() {
  flows = [];
  manager = true;
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  vi.mocked(console.error).mockClear();
  mocked.admin.mockReset().mockImplementation(adminClient);
  mocked.user.mockReset().mockResolvedValue({ id: starter });
  mocked.access.mockReset().mockImplementation(async () => {
    const user = await mocked.user();
    return manager
      ? {
          ok: true,
          context: {
            supabase: {
              from: () => ({ select: () => ({ eq: mocked.currentInstallations }) }),
            },
            user,
            workspace: { slug: "acme" },
          },
        }
      : { ok: false, error: "Managers only.", status: 403 };
  });
  mocked.currentInstallations.mockReset().mockResolvedValue({ data: [], error: null });
  mocked.linkable.mockReset().mockResolvedValue([{ installationId }]);
  mocked.upsert.mockReset().mockResolvedValue({});
  mocked.sync.mockReset().mockResolvedValue({});
}

const flowInput = { source: "settings" as const, userId: starter, workspaceId };

describe("a GitHub connect state", () => {
  const step = fc.record({
    concurrent: fc.boolean(),
    cookie: fc.oneof(
      { weight: 5, arbitrary: fc.constant("this browser" as const) },
      { weight: 1, arbitrary: fc.constantFrom("none" as const, "another browser" as const) },
    ),
    minutes: fc.oneof(
      { weight: 5, arbitrary: fc.constantFrom(0, 1, 4) },
      { weight: 1, arbitrary: fc.constantFrom(10, 45) },
    ),
    role: fc.oneof(
      { weight: 5, arbitrary: fc.constant("manager" as const) },
      { weight: 2, arbitrary: fc.constantFrom("demoted" as const, "demoted meanwhile" as const) },
    ),
    user: fc.oneof(
      { weight: 5, arbitrary: fc.constant(starter) },
      { weight: 1, arbitrary: fc.constant(otherUser) },
    ),
  });

  // Fix: 004940de (#467)
  it("connects at most once, and only for the browser and user that started it, before expiry, while they still manage the workspace", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("install" as const, "link" as const),
        fc.array(step, { minLength: 2, maxLength: 6 }),
        async (kind, steps) => {
          reset();
          const state =
            kind === "install"
              ? await createGitHubInstallFlow(flowInput)
              : (await createGitHubLinkFlow({ ...flowInput, installationId })).state;
          let phase = kind === "install" ? "install" : "authorize";
          let elapsed = 0;
          let connections = 0;

          for (const { concurrent, cookie, minutes, role, user } of steps) {
            elapsed += minutes;
            vi.setSystemTime(Date.now() + minutes * 60_000);
            manager = role !== "demoted";
            mocked.user.mockResolvedValue({ id: user });
            stubGitHub(healthy, () => {
              if (role === "demoted meanwhile") manager = false;
            });
            const accepted =
              phase !== "used" &&
              cookie === "this browser" &&
              user === starter &&
              role !== "demoted" &&
              elapsed < 10;
            const send = () =>
              callback(
                state,
                { none: null, "this browser": state, "another browser": "x".repeat(43) }[cookie],
                phase === "install"
                  ? { installation_id: String(installationId) }
                  : { code: oauthCode },
              );
            const seen = (await Promise.all(concurrent ? [send(), send()] : [send()])).map(
              destination,
            );

            // The same callback delivered twice at once is still accepted once.
            const forwarded = seen.filter(({ origin }) => origin === "https://github.com");
            const connected = seen.filter(({ status }) => status === "connected");
            const connects = accepted && phase === "authorize" && role === "manager";
            expect(forwarded).toHaveLength(accepted && phase === "install" ? 1 : 0);
            expect(connected).toHaveLength(connects ? 1 : 0);
            if (connects) connections += 1;
            if (accepted) phase = phase === "install" ? "authorize" : "used";
            expect(mocked.upsert).toHaveBeenCalledTimes(connections);
          }
          for (const [input] of mocked.upsert.mock.calls)
            expect(input).toEqual({ installationId, workspaceId });
        },
      ),
      { numRuns: 300 },
    );
  });
});

type Kind = "install" | "link" | "pick";
type Failure = {
  /** The callback's own query, when GitHub reports the failure there. */
  denied?: boolean;
  github?: Partial<GitHub>;
  /** Null when the cause has no code of its own. */
  reason: GitHubConnectFailureReason | null;
  /** A picker filters installations the user cannot link instead of naming the rule. */
  pickReason?: GitHubConnectFailureReason;
  upsertError?: unknown;
};

const outage = fc
  .oneof(fc.constant(429), fc.integer({ min: 500, max: 599 }))
  .map((status): GitHubAnswer => ({ status }));
const unreachable = fc.oneof(outage, fc.constant<GitHubAnswer>("network error"));
const refusal = fc
  .constantFrom(400, 401, 403, 404, 422)
  .map((status): GitHubAnswer => ({ status }));
const failing = (
  request: keyof GitHub,
  answer: fc.Arbitrary<GitHubAnswer>,
  reason: GitHubConnectFailureReason,
  pickReason?: GitHubConnectFailureReason,
) => answer.map((value): Failure => ({ github: { [request]: value }, reason, pickReason }));
const listed = (change: Partial<typeof installation>, reason: GitHubConnectFailureReason) =>
  fc.constant<Failure>({
    github: {
      installations: {
        body: { total_count: 1, installations: [{ ...installation, ...change }] },
      },
    },
    pickReason: "no_linkable_installations",
    reason,
  });
const nothingToLink = "no_linkable_installations" as const;

const failures = fc.oneof(
  fc.constant<Failure>({ denied: true, reason: "denied" }),
  failing("exchange", unreachable, "github_unavailable"),
  failing(
    "exchange",
    fc.oneof(refusal, fc.constant<GitHubAnswer>({ body: { error: secret } })),
    "authorization_failed",
  ),
  failing("user", unreachable, "github_unavailable"),
  failing("user", refusal, "authorization_failed"),
  failing("installations", unreachable, "github_unavailable"),
  failing("membership", unreachable, "github_unavailable"),
  failing("membership", refusal, "not_org_admin", nothingToLink),
  failing(
    "installations",
    fc.constant<GitHubAnswer>({ body: { total_count: 0, installations: [] } }),
    "installation_not_visible",
    nothingToLink,
  ),
  listed({ app_id: 124 }, "wrong_app"),
  listed({ suspended_at: "2026-01-01T00:00:00Z" }, "installation_suspended"),
  listed({ target_type: "Enterprise" }, "unsupported_account"),
  listed(
    { account: { id: 6, login: "someone", type: "User" }, target_type: "User" },
    "not_account_owner",
  ),
);
const connectFailures = fc.oneof(
  { weight: 5, arbitrary: failures },
  {
    weight: 1,
    arbitrary: fc.constantFrom<Failure>(
      { reason: null, upsertError: new Error(secret) },
      { reason: null, upsertError: secret },
      {
        reason: "workspace_has_other_installation",
        upsertError: new GitHubConnectError("workspace_has_other_installation", secret),
      },
    ),
  },
);
const failedCallback = fc.oneof(
  fc.tuple(fc.constantFrom<Kind>("install", "link"), connectFailures),
  fc.tuple(fc.constant<Kind>("pick"), failures),
);

/** Runs a flow of this kind up to the callback that fails, and returns where the user lands. */
async function runFailingCallback(kind: Kind, failure: Failure) {
  reset();
  stubGitHub({ ...healthy, ...failure.github });
  if (failure.upsertError !== undefined) mocked.upsert.mockRejectedValue(failure.upsertError);
  let state: string;
  if (kind === "install") {
    state = await createGitHubInstallFlow(flowInput);
    await callback(state, state, { installation_id: String(installationId) });
  } else if (kind === "link") {
    ({ state } = await createGitHubLinkFlow({ ...flowInput, installationId }));
  } else {
    ({ state } = await createGitHubPickFlow(flowInput));
  }
  const response = await callback(
    state,
    state,
    failure.denied ? { error: "access_denied", error_description: secret } : { code: oauthCode },
  );
  return destination(response);
}

describe("a GitHub callback that fails", () => {
  // Fix: 78bcf25a (#1245)
  it("logs once and redirects with the code of the actual cause, or none when it has no code, and leaks no provider text, code or token", async () => {
    await fc.assert(
      fc.asyncProperty(failedCallback, async ([kind, failure]) => {
        const { href, reason } = await runFailingCallback(kind, failure);

        const expected = kind === "pick" ? (failure.pickReason ?? failure.reason) : failure.reason;
        expect(reason).toBe(expected);
        const logged = vi.mocked(console.error).mock.calls;
        expect(logged).toHaveLength(1);
        expect(logged[0]?.[1]).toMatchObject({ reason: expected ?? "unknown", workspaceId });
        expect(href).not.toContain("SECRET");
        expect(JSON.stringify(logged)).not.toContain("SECRET");
      }),
      { numRuns: 200 },
    );
  });
});

/** The retry a message names. Install and Link are different buttons on the page. */
function retryNamed(text: string) {
  return {
    install: /\bInstall GitHub App\b/.test(text),
    link: /\bLink\b/.test(text),
  };
}

function expectRetryFor(
  flow: "install" | "link",
  landed: { reason: string | null; status: string | null },
) {
  const feedback = githubReturnFeedback(landed.status, null, landed.reason);
  expect(feedback?.kind).toBe("error");
  const named = retryNamed(feedback?.text ?? "");
  if (flow === "install") expect(named.link, feedback?.text).toBe(false);
  // Only a user with nothing to link has to install the App first.
  else if (landed.reason !== nothingToLink) expect(named.install, feedback?.text).toBe(false);
}

describe("the message after a failed GitHub connection", () => {
  // Fix: 903492b8 (#1273)
  it.each([null, ...GITHUB_CONNECT_FAILURE_REASONS])(
    "names the retry of the flow that failed, not the other one, for reason %s",
    (reason) => {
      expectRetryFor("install", { reason, status: "failed" });
      expectRetryFor("link", { reason, status: "link_failed" });
    },
  );

  // Fix: 903492b8 (#1273)
  it("is worded for a link after every failed link callback and for an install after every failed install callback", async () => {
    await fc.assert(
      fc.asyncProperty(failedCallback, async ([kind, failure]) => {
        const landed = await runFailingCallback(kind, failure);
        const flow = kind === "install" ? "install" : "link";
        expectRetryFor(flow, landed);
        expect(landed.status).toBe(flow === "install" ? "failed" : "link_failed");
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 903492b8 (#1273)
  it("is worded for a link after every refusal or error of the link route", async () => {
    const thrown = fc.oneof(
      fc.constantFrom<unknown>(new Error(secret), secret),
      fc
        .constantFrom(...GITHUB_CONNECT_FAILURE_REASONS)
        .map((reason) => new GitHubConnectError(reason)),
    );
    const refusals = fc.oneof(
      thrown.map((error) => () => mocked.linkable.mockRejectedValue(error)),
      thrown.map((error) => () => mocked.currentInstallations.mockRejectedValue(error)),
      fc.integer({ min: 72 }).map((other) => () => {
        mocked.currentInstallations.mockResolvedValue({
          data: [{ installation_id: other }],
          error: null,
        });
      }),
      fc.constant(() => mocked.linkable.mockResolvedValue([])),
    );
    await fc.assert(
      fc.asyncProperty(
        refusals,
        fc.constantFrom("onboarding", "settings"),
        async (fail, source) => {
          reset();
          fail();
          const response = await POST(
            new Request(`${appUrl}/api/github/link`, {
              method: "POST",
              body: new URLSearchParams({
                installationId: String(installationId),
                source,
                workspaceId,
              }),
              headers: { Origin: appUrl },
            }),
          );
          const landed = destination(response);
          expectRetryFor("link", landed);
          expect(landed.status).toBe("link_failed");
        },
      ),
      { numRuns: 100 },
    );
  });
});
