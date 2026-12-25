import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  from: vi.fn(),
  sync: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock("@/features/github/service", () => ({
  syncGitHubRepositoriesForWorkspace: mocked.sync,
  upsertGitHubInstallationForWorkspace: mocked.upsert,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({ from: mocked.from }),
}));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async (workspaceId: string) => ({
    context: {
      user: { id: "11111111-1111-4111-8111-111111111111" },
      workspace: { id: workspaceId, slug: "acme" },
    },
    ok: true,
  }),
}));

import { GitHubConnectError } from "@/features/github/connect-errors";
import {
  createGitHubInstallFlow,
  createGitHubLinkFlow,
  createGitHubPickFlow,
  githubInstallCookieName,
} from "@/features/github/state";

import { GET } from "./route";

const APP_ID = 12_345;
const GITHUB_USER_ID = 10;
const flowInput = {
  userId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
};

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
/** What a write to workspace_onboarding does. */
let onboarding: "ok" | "returns an error" | "throws";

function fakeTable(table: string) {
  const filters: ((row: Row) => boolean)[] = [];
  let apply: (rows: Row[]) => void = () => undefined;
  const run = async () => {
    if (table === "workspace_onboarding") {
      if (onboarding === "throws") throw new Error("connection lost");
      if (onboarding === "returns an error") return { data: null, error: { message: "refused" } };
    }
    const matched = (tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
    apply(matched);
    return { data: matched, error: null };
  };
  const where = (filter: (row: Row) => boolean) => (filters.push(filter), query);
  const query = {
    delete: () => {
      apply = (rows) =>
        (tables[table] = (tables[table] ?? []).filter((row) => !rows.includes(row)));
      return query;
    },
    eq: (column: string, value: unknown) => where((row) => row[column] === value),
    gt: (column: string, value: string) => where((row) => String(row[column]) > value),
    insert: async (row: Row) => {
      (tables[table] ??= []).push({ installation_id: null, ...row });
      return { error: null };
    },
    lt: (column: string, value: string) => where((row) => String(row[column]) < value),
    maybeSingle: async () => {
      const { data, error } = await run();
      return { data: data?.[0] ? { ...data[0] } : null, error };
    },
    neq: (column: string, value: unknown) => where((row) => row[column] !== value),
    select: () => query,
    then: (...handlers: Parameters<ReturnType<typeof run>["then"]>) => run().then(...handlers),
    update: (values: Row) => {
      apply = (rows) => rows.forEach((row) => Object.assign(row, values));
      return query;
    },
  };
  return query;
}

type Installation = {
  account: { id: number; login: string; type: string };
  app_id: number;
  id: number;
  suspended_at: string | null;
  target_type: string;
};
type Membership = { orgId: number; role: string; state: string; userId: number } | null;
type World = { installations: { installation: Installation; membership: Membership }[] };

/** GitHub's own answers for the authorizing user, paged like the real endpoints. */
function fakeGitHub(world: World) {
  return async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/login/oauth/access_token") {
      return Response.json({ access_token: "ghu_token", scope: "", token_type: "bearer" });
    }
    if (url.pathname === "/user") return Response.json({ id: GITHUB_USER_ID, type: "User" });
    if (url.pathname === "/user/installations") {
      const size = Number(url.searchParams.get("per_page"));
      const start = (Number(url.searchParams.get("page")) - 1) * size;
      return Response.json({
        installations: world.installations
          .slice(start, start + size)
          .map(({ installation }) => installation),
        total_count: world.installations.length,
      });
    }
    const login = url.pathname.match(/^\/user\/memberships\/orgs\/(.+)$/)?.[1];
    const membership = world.installations.find(
      ({ installation }) => installation.account.login === login,
    )?.membership;
    if (!membership) return Response.json({ message: "Not Found" }, { status: 404 });
    return Response.json({
      organization: { id: membership.orgId },
      role: membership.role,
      state: membership.state,
      user: { id: membership.userId },
    });
  };
}

/** The user owns the personal account, or is an active admin of exactly this organization. */
function userOwns({ installation, membership }: World["installations"][number]) {
  const { account } = installation;
  if (installation.app_id !== APP_ID || installation.suspended_at !== null) return false;
  if (account.type === "User") return account.id === GITHUB_USER_ID;
  return (
    account.type === "Organization" &&
    membership?.orgId === account.id &&
    membership.userId === GITHUB_USER_ID &&
    membership.role === "admin" &&
    membership.state === "active"
  );
}

const mostly = <T>(usual: T, ...others: T[]) =>
  fc.oneof(
    { arbitrary: fc.constant(usual), weight: 6 },
    { arbitrary: fc.constantFrom(...others), weight: 1 },
  );

const installationArbitrary = fc
  .record({
    appId: mostly(APP_ID, 999),
    membership: fc.option(
      fc.record({
        role: mostly("admin", "member", "billing_manager"),
        sameOrg: mostly(true, false),
        state: mostly("active", "pending"),
        userId: mostly(GITHUB_USER_ID, 11),
      }),
      { freq: 5 },
    ),
    ownAccount: fc.boolean(),
    suspended: mostly<string | null>(null, "2026-01-01T00:00:00Z"),
    type: fc.constantFrom("User", "Organization", "Organization", "Enterprise"),
  })
  .map((shape) => (index: number): World["installations"][number] => {
    const accountId = shape.type === "User" && shape.ownAccount ? GITHUB_USER_ID : 1_000 + index;
    return {
      installation: {
        account: { id: accountId, login: `account-${index}`, type: shape.type },
        app_id: shape.appId,
        id: 70 + index,
        suspended_at: shape.suspended,
        target_type: shape.type,
      },
      membership:
        shape.type === "Organization" && shape.membership
          ? { ...shape.membership, orgId: shape.membership.sameOrg ? accountId : 5_000 + index }
          : null,
    };
  });

const worldArbitrary: fc.Arbitrary<World> = fc
  .tuple(
    fc.constantFrom(0, 0, 0, 98, 100, 205),
    fc.array(installationArbitrary, { maxLength: 4, minLength: 1 }),
    installationArbitrary,
  )
  .map(([padding, installations, filler]) => ({
    installations: [
      ...Array.from({ length: padding }, (_, index) => filler(500 + index)),
      ...installations.map((build, index) => build(index)),
    ],
  }));

const callbackArbitrary = fc.record({
  browserHoldsState: mostly(true, false),
  code: mostly<string | undefined>("oauth-code", undefined),
  /** Which installation the query string names; 4 and above exist nowhere. */
  installationIndex: fc.nat({ max: 5 }),
});

function callback(input: {
  browserHoldsState: boolean;
  code?: string;
  installationId?: number;
  state: string;
}) {
  const url = new URL("https://wallie.dev/api/github/callback");
  url.searchParams.set("state", input.state);
  if (input.code) url.searchParams.set("code", input.code);
  if (input.installationId) url.searchParams.set("installation_id", String(input.installationId));
  const headers = input.browserHoldsState
    ? { Cookie: `${githubInstallCookieName}=${input.state}` }
    : undefined;
  return GET(new NextRequest(url, { headers }));
}

function redirectQuery(response: Response) {
  return new URL(String(response.headers.get("location"))).searchParams;
}

beforeEach(() => {
  for (const [name, value] of Object.entries({
    GITHUB_APP_CLIENT_ID: "client-id",
    GITHUB_APP_CLIENT_SECRET: "client-secret",
    GITHUB_APP_ID: String(APP_ID),
    GITHUB_APP_PRIVATE_KEY: "private-key",
    GITHUB_WEBHOOK_SECRET: "webhook-secret",
    NEXT_PUBLIC_APP_URL: "https://wallie.dev",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "secret-key",
    WALLIE_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  })) {
    vi.stubEnv(name, value);
  }
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocked.from.mockImplementation(fakeTable);
  onboarding = "ok";
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/github/callback", () => {
  // Fix: 004940de (#467)
  it("connects only the installation its flow holds, once, and only when GitHub confirms the user owns it", async () => {
    await fc.assert(
      fc.asyncProperty(
        worldArbitrary,
        fc.constantFrom("install" as const, "install" as const, "link" as const, "pick" as const),
        fc.nat({ max: 5 }),
        fc.array(callbackArbitrary, { maxLength: 4, minLength: 2 }),
        async (world, kind, linkIndex, callbacks) => {
          tables = {};
          const connected: number[] = [];
          mocked.sync.mockResolvedValue(undefined);
          mocked.upsert.mockImplementation(
            async (input: { installationId: number }) => void connected.push(input.installationId),
          );
          vi.stubGlobal("fetch", fakeGitHub(world));
          const flow = { ...flowInput, source: "settings" as const };
          const linkedId = 70 + linkIndex;
          const { state } =
            kind === "install"
              ? { state: await createGitHubInstallFlow(flow) }
              : kind === "link"
                ? await createGitHubLinkFlow({ ...flow, installationId: linkedId })
                : await createGitHubPickFlow(flow);

          // The installation the flow is bound to; a flow ends when its code is used.
          let bound = kind === "link" ? linkedId : null;
          let ended = false;
          const expected: number[] = [];
          for (const { browserHoldsState, code, installationIndex } of callbacks) {
            const installationId = 70 + installationIndex;
            const response = await callback({ browserHoldsState, code, installationId, state });

            let connects = false;
            if (browserHoldsState && !ended) {
              // A pick flow only lists what the user may link; its callback connects nothing.
              if (kind === "pick") ended = Boolean(code);
              else if (bound === null) bound = installationId;
              else if (code) {
                ended = true;
                const target = world.installations.find(
                  ({ installation }) => installation.id === bound,
                );
                connects = target !== undefined && userOwns(target);
                if (connects) expected.push(bound);
              }
            }
            expect(connected).toEqual(expected);
            expect(redirectQuery(response).get("github") === "connected").toBe(connects);
          }
        },
      ),
      {
        // The same callback from another browser, then from the user's own, then replayed.
        examples: [
          [
            {
              installations: [
                {
                  installation: {
                    account: { id: GITHUB_USER_ID, login: "me", type: "User" },
                    app_id: APP_ID,
                    id: 70,
                    suspended_at: null,
                    target_type: "User",
                  },
                  membership: null,
                },
              ],
            },
            "link",
            0,
            [false, true, true].map((browserHoldsState) => ({
              browserHoldsState,
              code: "oauth-code",
              installationIndex: 0,
            })),
          ],
        ],
        numRuns: 250,
      },
    );
  });

  // Fix: 78bcf25a (#1245)
  it("reports connected once the installation is stored, whatever fails afterwards, and names a failed repository sync", async () => {
    const syncErrors = [
      null,
      new Error("GitHub timed out"),
      new GitHubConnectError("github_unavailable"),
      "not an Error",
    ];
    for (const source of ["onboarding", "settings"] as const) {
      for (const syncError of syncErrors) {
        for (const outcome of ["ok", "returns an error", "throws"] as const) {
          tables = { workspace_onboarding: [{ workspace_id: flowInput.workspaceId }] };
          onboarding = outcome;
          const connected: number[] = [];
          mocked.upsert.mockImplementation(
            async (input: { installationId: number }) => void connected.push(input.installationId),
          );
          mocked.sync.mockImplementation(async () => {
            if (syncError) throw syncError;
          });
          const owned = {
            account: { id: GITHUB_USER_ID, login: "me", type: "User" },
            app_id: APP_ID,
            id: 71,
            suspended_at: null,
            target_type: "User",
          };
          vi.stubGlobal(
            "fetch",
            fakeGitHub({ installations: [{ installation: owned, membership: null }] }),
          );
          const state = await createGitHubInstallFlow({ ...flowInput, source });
          await callback({ browserHoldsState: true, installationId: 71, state });

          const response = await callback({ browserHoldsState: true, code: "oauth-code", state });

          expect(connected).toEqual([71]);
          const query = redirectQuery(response);
          expect({ reason: query.get("reason"), status: query.get("github") }).toEqual({
            reason: syncError ? "repositories_unsynced" : null,
            status: "connected",
          });
          expect(tables.workspace_onboarding[0].status).toBe(
            source === "onboarding" && outcome === "ok" ? "in_progress" : undefined,
          );
        }
      }
    }
  });
});
