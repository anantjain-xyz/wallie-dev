import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => mock }));

import {
  advanceGitHubInstallFlow,
  chooseGitHubLinkInstallation,
  consumeGitHubInstallFlow,
  consumeGitHubPickFlow,
  createGitHubChooseFlow,
  createGitHubInstallFlow,
  createGitHubLinkFlow,
  createGitHubPickFlow,
  githubCodeChallenge,
  githubFlowChoices,
  githubInstallCookieName,
  githubInstallCookieOptions,
  hashGitHubState,
  loadGitHubChooseFlowChoices,
  loadGitHubInstallFlow,
  matchesGitHubStateCookie,
  readGitHubStateCookie,
  type GitHubInstallFlow,
} from "./state";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import { verifyGitHubWebhookRequest } from "./webhooks";

type Row = Record<string, unknown>;
let rows: Row[];

// Execute filters against an in-memory table so missing user, expiry, or CAS guards fail tests.
function query() {
  let operation = "select";
  let values: Row = {};
  const filters: ((row: Row) => boolean)[] = [];
  function execute() {
    const matches = rows.filter((row) => filters.every((test) => test(row)));
    if (operation === "insert") rows.push({ phase: "install", installation_id: null, ...values });
    if (operation === "update") matches.forEach((row) => Object.assign(row, values));
    if (operation === "delete") rows = rows.filter((row) => !matches.includes(row));
    return { data: matches[0] ? { ...matches[0] } : null, error: null };
  }
  const builder = {
    select: () => builder,
    insert: (input: Row) => {
      operation = "insert";
      values = input;
      return builder;
    },
    update: (input: Row) => {
      operation = "update";
      values = input;
      return builder;
    },
    delete: () => {
      operation = "delete";
      return builder;
    },
    eq: (key: string, value: unknown) => {
      filters.push((row) => row[key] === value);
      return builder;
    },
    gt: (key: string, value: string) => {
      filters.push((row) => String(row[key]) > value);
      return builder;
    },
    lt: (key: string, value: string) => {
      filters.push((row) => String(row[key]) < value);
      return builder;
    },
    maybeSingle: async () => execute(),
    then: (resolve: (value: ReturnType<typeof execute>) => unknown) =>
      Promise.resolve(execute()).then(resolve),
  };
  return builder;
}

const input = { source: "settings" as const, userId: "user-a", workspaceId: "workspace-a" };

beforeEach(() => {
  rows = [];
  mock.from.mockReset().mockImplementation((table: string) => {
    expect(table).toBe("github_install_flows");
    return query();
  });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-08T00:00:00Z"));
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "a".repeat(64));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function start() {
  const state = await createGitHubInstallFlow(input);
  const flow = await loadGitHubInstallFlow(state, input.userId);
  expect(flow).not.toBeNull();
  return { state, flow: flow as GitHubInstallFlow };
}

describe("GitHub install flows", () => {
  it("stores only a state hash and encrypted independent PKCE verifier, expiring in ten minutes", async () => {
    const { state, flow } = await start();
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(flow.state_hash).toBe(hashGitHubState(state));
    expect(JSON.stringify(rows)).not.toContain(state);
    const verifier = decryptSecretValue(flow.encrypted_code_verifier);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier).not.toBe(state);
    expect(JSON.stringify(rows)).not.toContain(verifier);
    expect(flow.expires_at).toBe("2026-09-08T00:10:00.000Z");
    expect(await createGitHubInstallFlow(input)).not.toBe(state);
  });

  it("denies other users, unknown states, and expired flows", async () => {
    const { state } = await start();
    expect(await loadGitHubInstallFlow(state, "user-b")).toBeNull();
    expect(await loadGitHubInstallFlow("x".repeat(43), input.userId)).toBeNull();
    vi.advanceTimersByTime(600_000);
    expect(await loadGitHubInstallFlow(state, input.userId)).toBeNull();
  });

  it("advances once and consumes once, retaining the candidate from the winning callback", async () => {
    const { state, flow } = await start();
    expect(
      await Promise.all([advanceGitHubInstallFlow(flow, 42), advanceGitHubInstallFlow(flow, 99)]),
    ).toEqual([true, false]);
    const authorized = (await loadGitHubInstallFlow(state, input.userId)) as GitHubInstallFlow;
    expect(authorized.installation_id).toBe(42);
    expect(
      await Promise.all([
        consumeGitHubInstallFlow(authorized),
        consumeGitHubInstallFlow(authorized),
      ]),
    ).toEqual([true, false]);
    expect(await loadGitHubInstallFlow(state, input.userId)).toBeNull();
  });

  it("refuses to consume the install phase or a changed identity, workspace, or candidate", async () => {
    const { state, flow } = await start();
    expect(await consumeGitHubInstallFlow(flow)).toBe(false);
    expect(await advanceGitHubInstallFlow({ ...flow, user_id: "user-b" }, 42)).toBe(false);
    expect(await advanceGitHubInstallFlow({ ...flow, workspace_id: "workspace-b" }, 42)).toBe(
      false,
    );
    await advanceGitHubInstallFlow(flow, 42);
    const authorized = (await loadGitHubInstallFlow(state, input.userId)) as GitHubInstallFlow;
    for (const altered of [
      { user_id: "user-b" },
      { workspace_id: "workspace-b" },
      { installation_id: 99 },
    ]) {
      expect(await consumeGitHubInstallFlow({ ...authorized, ...altered })).toBe(false);
    }
    expect(await consumeGitHubInstallFlow(authorized)).toBe(true);
  });

  it("rechecks expiry at both mutations after a flow was loaded", async () => {
    const { flow } = await start();
    vi.advanceTimersByTime(600_000);
    expect(await advanceGitHubInstallFlow(flow, 42)).toBe(false);
    vi.setSystemTime(new Date("2026-09-08T00:00:00Z"));
    await advanceGitHubInstallFlow(flow, 42);
    const authorized = { ...flow, installation_id: 42, phase: "authorize" };
    vi.advanceTimersByTime(600_000);
    expect(await consumeGitHubInstallFlow(authorized)).toBe(false);
  });

  it("starts a link flow at the authorize phase with a PKCE challenge for its own verifier", async () => {
    const { state, codeChallenge } = await createGitHubLinkFlow({ ...input, installationId: 71 });
    const flow = (await loadGitHubInstallFlow(state, input.userId)) as GitHubInstallFlow;
    expect(flow).toMatchObject({
      installation_id: 71,
      phase: "authorize",
      source: "settings",
      user_id: input.userId,
      workspace_id: input.workspaceId,
    });
    expect(codeChallenge).toBe(
      githubCodeChallenge(decryptSecretValue(flow.encrypted_code_verifier)),
    );
    expect(JSON.stringify(rows)).not.toContain(state);
    // The install-phase transition cannot overwrite the requested installation.
    expect(await advanceGitHubInstallFlow(flow, 99)).toBe(false);
    expect(await consumeGitHubInstallFlow({ ...flow, installation_id: 99 })).toBe(false);
    expect(await consumeGitHubInstallFlow(flow)).toBe(true);
    expect(await loadGitHubInstallFlow(state, input.userId)).toBeNull();
  });

  it("records which flows are links, so their failures say Link", async () => {
    const installState = await createGitHubInstallFlow(input);
    const { state: linkState } = await createGitHubLinkFlow({ ...input, installationId: 71 });
    expect(await loadGitHubInstallFlow(installState, input.userId)).toMatchObject({
      kind: "install",
    });
    expect(await loadGitHubInstallFlow(linkState, input.userId)).toMatchObject({ kind: "link" });
  });

  it("only cleans up expired flows for the current user", async () => {
    await start();
    await createGitHubInstallFlow({ ...input, userId: "user-b" });
    vi.advanceTimersByTime(600_001);
    await start();
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.user_id === "user-b")).toBe(true);
  });
});

describe("GitHub link picker flows", () => {
  const choices = [
    { installationId: 71, targetName: "acme", targetType: "Organization" as const },
    { installationId: 88, targetName: "riley", targetType: "User" as const },
  ];

  async function pick() {
    const { state, codeChallenge } = await createGitHubPickFlow(input);
    return {
      codeChallenge,
      flow: (await loadGitHubInstallFlow(state, input.userId)) as GitHubInstallFlow,
      state,
    };
  }

  async function choose(overrides: Partial<typeof input> = {}) {
    const state = await createGitHubChooseFlow({ ...input, ...overrides, choices });
    const flow = await loadGitHubInstallFlow(state, overrides.userId ?? input.userId);
    return { flow: flow as GitHubInstallFlow, state };
  }

  it("starts a pick with no installation and a PKCE challenge for its own verifier", async () => {
    const { codeChallenge, flow, state } = await pick();
    expect(flow).toMatchObject({ installation_id: null, kind: "link", phase: "pick" });
    expect(flow.installation_choices).toBeUndefined();
    expect(codeChallenge).toBe(
      githubCodeChallenge(decryptSecretValue(flow.encrypted_code_verifier)),
    );
    expect(JSON.stringify(rows)).not.toContain(state);
    // Neither the install nor the authorize transitions apply to a pick.
    expect(await advanceGitHubInstallFlow(flow, 71)).toBe(false);
    expect(await consumeGitHubInstallFlow(flow)).toBe(false);
  });

  it("consumes a pick once, for its own user and workspace, before it expires", async () => {
    const { flow, state } = await pick();
    expect(await consumeGitHubPickFlow({ ...flow, user_id: "user-b" })).toBe(false);
    expect(await consumeGitHubPickFlow({ ...flow, workspace_id: "workspace-b" })).toBe(false);
    expect(await Promise.all([consumeGitHubPickFlow(flow), consumeGitHubPickFlow(flow)])).toEqual([
      true,
      false,
    ]);
    expect(await loadGitHubInstallFlow(state, input.userId)).toBeNull();

    const { flow: expiring } = await pick();
    vi.advanceTimersByTime(600_000);
    expect(await consumeGitHubPickFlow(expiring)).toBe(false);
  });

  it("never consumes an authorize-phase link flow as a pick", async () => {
    const { state } = await createGitHubLinkFlow({ ...input, installationId: 71 });
    const flow = (await loadGitHubInstallFlow(state, input.userId)) as GitHubInstallFlow;
    expect(await consumeGitHubPickFlow({ ...flow, phase: "pick" })).toBe(false);
  });

  it("stores the listed installations under a new state and verifier", async () => {
    const { flow: picked } = await pick();
    const { flow, state } = await choose();
    expect(flow).toMatchObject({ installation_id: null, kind: "link", phase: "choose" });
    expect(flow.installation_choices).toEqual([
      { id: 71, login: "acme", type: "Organization" },
      { id: 88, login: "riley", type: "User" },
    ]);
    expect(githubFlowChoices(flow)).toEqual(choices);
    expect(flow.state_hash).toBe(hashGitHubState(state));
    expect(flow.encrypted_code_verifier).not.toBe(picked.encrypted_code_verifier);
  });

  it("refuses to store an empty or malformed list", async () => {
    await expect(createGitHubChooseFlow({ ...input, choices: [] })).rejects.toThrow();
    await expect(
      createGitHubChooseFlow({
        ...input,
        choices: [{ installationId: 0, targetName: "acme", targetType: "User" }],
      }),
    ).rejects.toThrow();
    expect(rows).toHaveLength(0);
  });

  it("turns a choose flow into an authorize-phase link flow once, for one of its own choices", async () => {
    const { flow, state } = await choose();
    expect(await chooseGitHubLinkInstallation(flow, 99)).toBe(false);
    expect(await chooseGitHubLinkInstallation({ ...flow, user_id: "user-b" }, 71)).toBe(false);
    expect(await chooseGitHubLinkInstallation({ ...flow, workspace_id: "workspace-b" }, 71)).toBe(
      false,
    );
    expect(
      await Promise.all([
        chooseGitHubLinkInstallation(flow, 71),
        chooseGitHubLinkInstallation(flow, 88),
      ]),
    ).toEqual([true, false]);
    const authorized = (await loadGitHubInstallFlow(state, input.userId)) as GitHubInstallFlow;
    expect(authorized).toMatchObject({
      installation_choices: null,
      installation_id: 71,
      kind: "link",
      phase: "authorize",
    });
    // Same verifier: the challenge sent to GitHub is for the choose flow's own secret.
    expect(authorized.encrypted_code_verifier).toBe(flow.encrypted_code_verifier);
    expect(await consumeGitHubInstallFlow(authorized)).toBe(true);
  });

  it("refuses a choice once the choose flow has expired", async () => {
    const { flow } = await choose();
    vi.advanceTimersByTime(600_000);
    expect(await chooseGitHubLinkInstallation(flow, 71)).toBe(false);
  });

  it("shows only the choices of the choose flow this browser's cookie names", async () => {
    const { state } = await choose();
    const other = await createGitHubChooseFlow({
      ...input,
      choices: [{ installationId: 5, targetName: "other-browser", targetType: "User" }],
    });
    expect(await loadGitHubChooseFlowChoices(state, input.userId, input.workspaceId)).toEqual(
      choices,
    );
    expect(await loadGitHubChooseFlowChoices(other, input.userId, input.workspaceId)).toEqual([
      { installationId: 5, targetName: "other-browser", targetType: "User" },
    ]);
  });

  it("shows nothing to a browser without a cookie or with a stale or mismatched one", async () => {
    const { state } = await choose();
    const { state: pickState } = await pick();
    for (const cookie of [null, undefined, "", "not-a-state", "x".repeat(43), pickState]) {
      expect(await loadGitHubChooseFlowChoices(cookie, input.userId, input.workspaceId)).toEqual(
        [],
      );
    }
    expect(await loadGitHubChooseFlowChoices(state, "user-b", input.workspaceId)).toEqual([]);
    expect(await loadGitHubChooseFlowChoices(state, input.userId, "workspace-b")).toEqual([]);
    const { state: linkState } = await createGitHubLinkFlow({ ...input, installationId: 71 });
    expect(await loadGitHubChooseFlowChoices(linkState, input.userId, input.workspaceId)).toEqual(
      [],
    );
    vi.advanceTimersByTime(600_000);
    expect(await loadGitHubChooseFlowChoices(state, input.userId, input.workspaceId)).toEqual([]);
  });
});

describe("browser binding and PKCE", () => {
  it("reads only a well-formed flow cookie from a Cookie header", () => {
    const state = "a".repeat(43);
    expect(readGitHubStateCookie(`other=1; ${githubInstallCookieName}=${state}; x=y`)).toBe(state);
    expect(readGitHubStateCookie(`${githubInstallCookieName}=${state}`)).toBe(state);
    expect(readGitHubStateCookie(null)).toBeNull();
    expect(readGitHubStateCookie("")).toBeNull();
    expect(readGitHubStateCookie(`x${githubInstallCookieName}=${state}`)).toBeNull();
    expect(readGitHubStateCookie(`${githubInstallCookieName}=${state}x`)).toBeNull();
    expect(readGitHubStateCookie(`${githubInstallCookieName}=`)).toBeNull();
  });

  it.each([null, undefined, "", "signed.payload", "x".repeat(42), "x".repeat(44), "!".repeat(43)])(
    "rejects malformed state %s",
    (state) => {
      expect(matchesGitHubStateCookie(state, state)).toBe(false);
    },
  );
  it("requires the exact flow cookie and limits its scope", () => {
    const state = "a".repeat(43);
    expect(matchesGitHubStateCookie(state, state)).toBe(true);
    expect(matchesGitHubStateCookie(state, "b".repeat(43))).toBe(false);
    expect(matchesGitHubStateCookie(state, undefined)).toBe(false);
    expect(githubInstallCookieOptions("https://wallie.dev")).toEqual({
      httpOnly: true,
      maxAge: 600,
      path: "/",
      sameSite: "lax",
      secure: true,
    });
    expect(githubInstallCookieOptions("http://localhost:3000").secure).toBe(false);
  });
  it("matches the RFC 7636 S256 example", () => {
    expect(githubCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});

it("preserves valid webhook signature verification", async () => {
  const env = {
    NEXT_PUBLIC_APP_URL: "https://wallie.dev",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "public-key",
    SUPABASE_SECRET_KEY: "secret-key",
    WALLIE_ENCRYPTION_KEY: "a".repeat(64),
    GITHUB_WEBHOOK_SECRET: "webhook-secret",
  };
  const payload = JSON.stringify({ installation: { id: 42 } });
  const signature = `sha256=${createHmac("sha256", env.GITHUB_WEBHOOK_SECRET).update(payload).digest("hex")}`;
  expect(await verifyGitHubWebhookRequest(payload, signature, env)).toBe(true);
  expect(await verifyGitHubWebhookRequest(payload, "sha256=deadbeef", env)).toBe(false);
});
