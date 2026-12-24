import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CURSOR_AUTH_FLOW_LEASE_MS,
  claimNextCursorAuthFlow,
  completeCursorAuthFlow,
  createCursorAuthClaimToken,
  processClaimedCursorAuthFlow,
  processNextCursorAuthFlow,
  publishCursorLoginUrl,
  startCursorAuthProcessor,
} from "@/lib/cursor/auth-processor";

const loginCursor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cursor/login-native", () => ({
  DEFAULT_LOGIN_API_KEY_TTL_MS: 7_776_000_000,
  loginCursor,
}));
vi.mock("@/lib/secrets/crypto", () => ({
  encryptSecretValue: (value: string) => `encrypted:${value}`,
}));

afterEach(() => {
  vi.useRealTimers();
  loginCursor.mockReset();
});

/** Records every PostgREST request a processor makes against the admin client. */
function countingAdmin(claimed: Array<{ id: string; expires_at: string }> = []) {
  const requests: string[] = [];
  const updates: Array<Record<string, unknown>> = [];
  const filters: Array<[string, unknown[]]> = [];
  const rpc = vi.fn((name: string, args: Record<string, unknown>) => {
    requests.push(`rpc:${name}`);
    if (name === "claim_next_cursor_auth_flow") {
      return Promise.resolve({ data: claimed.splice(0, 1), error: null });
    }
    if (name === "complete_cursor_auth_flow") {
      return Promise.resolve({ data: args.p_claimed_by !== undefined, error: null });
    }
    return Promise.resolve({ data: null, error: null });
  });
  const from = vi.fn((table: string) => ({
    update: (values: Record<string, unknown>) => {
      requests.push(`update:${table}`);
      updates.push(values);
      const builder = {
        eq: (...args: unknown[]) => {
          filters.push(["eq", args]);
          return builder;
        },
        in: (...args: unknown[]) => {
          filters.push(["in", args]);
          return builder;
        },
        maybeSingle: () => Promise.resolve({ data: { id: "flow-1" }, error: null }),
        select: () => builder,
        then: (resolve: (value: { error: null }) => void) => resolve({ error: null }),
      };
      return builder;
    },
  }));
  return { admin: { from, rpc } as never, filters, from, requests, rpc, updates };
}

describe("startCursorAuthProcessor", () => {
  it("processes sign-in flows concurrently up to a bounded limit", async () => {
    vi.useFakeTimers();
    const processFlow = vi.fn(
      (_admin: unknown, _workerId: string, signal?: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          signal?.addEventListener("abort", () => resolve(true), { once: true });
        }),
    );
    const processor = startCursorAuthProcessor({} as never, "worker-1", {
      concurrencyLimit: 2,
      pollIntervalMs: 100,
      processFlow,
    });

    expect(processFlow).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(processFlow).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(processFlow).toHaveBeenCalledTimes(2);

    await processor.stop();
    expect(processFlow.mock.calls.every((call) => call[2]?.aborted)).toBe(true);
  });
});

describe("completeCursorAuthFlow", () => {
  it("delegates credential publication and flow completion to one guarded RPC", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null });
    const completed = await completeCursorAuthFlow({ rpc } as never, {
      accountEmail: "person@example.com",
      apiKeyExpiresAt: "2099-01-01T00:00:00.000Z",
      claimedBy: "worker-1",
      completedAt: "2026-08-29T22:00:00.000Z",
      encryptedApiKey: "encrypted-key",
      flowId: "00000000-0000-4000-8000-000000000001",
    });

    expect(completed).toBe(false);
    expect(rpc).toHaveBeenCalledWith("complete_cursor_auth_flow", {
      p_account_email: "person@example.com",
      p_api_key_expires_at: "2099-01-01T00:00:00.000Z",
      p_claimed_by: "worker-1",
      p_completed_at: "2026-08-29T22:00:00.000Z",
      p_encrypted_api_key: "encrypted-key",
      p_flow_id: "00000000-0000-4000-8000-000000000001",
    });
  });
});

describe("createCursorAuthClaimToken", () => {
  it("mints a unique token for every claim made by the same worker", () => {
    const first = createCursorAuthClaimToken("worker-1");
    const second = createCursorAuthClaimToken("worker-1");

    expect(first).toMatch(/^worker-1:/);
    expect(second).toMatch(/^worker-1:/);
    expect(second).not.toBe(first);
  });
});

describe("publishCursorLoginUrl", () => {
  it("executes the guarded update and reports whether the claim still exists", async () => {
    const calls: Array<[string, unknown[]]> = [];
    const builder = {
      eq: (...args: unknown[]) => {
        calls.push(["eq", args]);
        return builder;
      },
      in: (...args: unknown[]) => {
        calls.push(["in", args]);
        return builder;
      },
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: "flow-1" }, error: null }),
      select: (...args: unknown[]) => {
        calls.push(["select", args]);
        return builder;
      },
    };
    const update = vi.fn(() => builder);

    const published = await publishCursorLoginUrl({ from: () => ({ update }) } as never, {
      claimToken: "worker-1:claim-1",
      flowId: "flow-1",
      loginUrl: "https://cursor.com/login/flow-1",
    });

    expect(published).toBe(true);
    expect(update).toHaveBeenCalledWith({
      login_url: "https://cursor.com/login/flow-1",
      status: "prompted",
    });
    expect(calls).toEqual([
      ["eq", ["id", "flow-1"]],
      ["eq", ["claimed_by", "worker-1:claim-1"]],
      ["in", ["status", ["processing", "prompted"]]],
      ["select", ["id"]],
    ]);
    expect(builder.maybeSingle).toHaveBeenCalledTimes(1);
  });
});

describe("claimNextCursorAuthFlow", () => {
  it("expires, reclaims and claims through one RPC with the worker clock and lease", async () => {
    const { admin, from, requests, rpc } = countingAdmin([
      { id: "flow-1", expires_at: "2026-08-29T23:40:00.000Z" },
    ]);
    const nowMs = Date.parse("2026-08-29T23:30:00.000Z");

    const claimed = await claimNextCursorAuthFlow(admin, "worker-1:claim-1", nowMs);

    expect(claimed).toEqual({
      claimToken: "worker-1:claim-1",
      flow: { id: "flow-1", expires_at: "2026-08-29T23:40:00.000Z" },
    });
    expect(rpc).toHaveBeenCalledWith("claim_next_cursor_auth_flow", {
      p_claim_token: "worker-1:claim-1",
      p_lease_ms: CURSOR_AUTH_FLOW_LEASE_MS,
      p_now: "2026-08-29T23:30:00.000Z",
    });
    expect(requests).toEqual(["rpc:claim_next_cursor_auth_flow"]);
    expect(from).not.toHaveBeenCalled();
  });

  it("returns null when no flow is claimable", async () => {
    const { admin } = countingAdmin();

    await expect(claimNextCursorAuthFlow(admin, "worker-1:claim-1")).resolves.toBeNull();
  });

  it("surfaces RPC failures to the processor loop", async () => {
    const failure = { code: "PGRST202", message: "function not found" };
    const admin = { rpc: vi.fn().mockResolvedValue({ data: null, error: failure }) } as never;

    await expect(claimNextCursorAuthFlow(admin, "worker-1:claim-1")).rejects.toBe(failure);
  });
});

describe("processNextCursorAuthFlow", () => {
  it("sends exactly one request when no sign-in is pending", async () => {
    const { admin, requests, rpc } = countingAdmin();

    await expect(processNextCursorAuthFlow(admin, "worker-1")).resolves.toBe(false);

    expect(requests).toEqual(["rpc:claim_next_cursor_auth_flow"]);
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({
      p_claim_token: expect.stringMatching(/^worker-1:/),
    });
    expect(loginCursor).not.toHaveBeenCalled();
  });

  it("processes a claimed flow under the claim token it sent", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-08-29T23:30:00.000Z"));
    loginCursor.mockImplementation(async (input: { onLoginUrl: (url: string) => unknown }) => {
      await input.onLoginUrl("https://cursor.com/login/flow-1");
      return { apiKey: "key", apiKeyExpiresAtMs: Date.parse("2099-01-01T00:00:00.000Z") };
    });
    const { admin, filters, requests, rpc, updates } = countingAdmin([
      { id: "flow-1", expires_at: "2026-08-29T23:40:00.000Z" },
    ]);

    await expect(processNextCursorAuthFlow(admin, "worker-1")).resolves.toBe(true);

    const claimToken = rpc.mock.calls[0]?.[1].p_claim_token;
    expect(claimToken).toMatch(/^worker-1:/);
    expect(requests).toEqual([
      "rpc:claim_next_cursor_auth_flow",
      "update:cursor_auth_flows",
      "rpc:complete_cursor_auth_flow",
    ]);
    expect(updates).toEqual([{ login_url: "https://cursor.com/login/flow-1", status: "prompted" }]);
    expect(filters).toContainEqual(["eq", ["claimed_by", claimToken]]);
    expect(rpc).toHaveBeenLastCalledWith(
      "complete_cursor_auth_flow",
      expect.objectContaining({
        p_claimed_by: claimToken,
        p_encrypted_api_key: "encrypted:key",
        p_flow_id: "flow-1",
      }),
    );
  });

  it("releases a claimed flow back to starting when the worker shuts down", async () => {
    const shutdown = new AbortController();
    loginCursor.mockImplementation(
      (input: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          input.signal.addEventListener("abort", () => reject(new Error("canceled")), {
            once: true,
          });
          shutdown.abort();
        }),
    );
    const { admin, filters, updates } = countingAdmin([
      { id: "flow-1", expires_at: new Date(Date.now() + 600_000).toISOString() },
    ]);

    await expect(processNextCursorAuthFlow(admin, "worker-1", shutdown.signal)).resolves.toBe(true);

    expect(updates).toEqual([
      {
        claimed_at: null,
        claimed_by: null,
        error_message: null,
        login_url: null,
        status: "starting",
      },
    ]);
    expect(filters).toContainEqual(["in", ["status", ["processing", "prompted"]]]);
  });
});

describe("processClaimedCursorAuthFlow", () => {
  it("records a failed sign-in and logs when that write fails", async () => {
    loginCursor.mockRejectedValueOnce(new Error("login failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const writeError = new Error("statement timeout");
    const builder = {
      eq: () => builder,
      in: vi.fn().mockResolvedValue({ data: null, error: writeError }),
    };
    const update = vi.fn(() => builder);

    try {
      await expect(
        processClaimedCursorAuthFlow(
          { from: () => ({ update }) } as never,
          { expires_at: new Date(Date.now() + 60_000).toISOString(), id: "flow-1" },
          "worker-1:claim-1",
        ),
      ).resolves.toBe(true);

      expect(update).toHaveBeenCalledWith({ error_message: "login failed", status: "error" });
      expect(builder.in).toHaveBeenCalledWith("status", ["processing", "prompted"]);
      expect(warn).toHaveBeenCalledWith("[cursor-auth] could not record the incomplete sign-in", {
        error: "statement timeout",
        flowId: "flow-1",
      });
    } finally {
      warn.mockRestore();
    }
  });
});

describe("processClaimedCursorAuthFlow lease renewal", () => {
  const release = {
    claimed_at: null,
    claimed_by: null,
    error_message: null,
    login_url: null,
    status: "starting",
  };
  type Renewal = { data: { id: string } | null; error: { message: string } | null };
  const renewed: Renewal = { data: { id: "flow-1" }, error: null };
  const failed: Renewal = { data: null, error: { message: "fetch failed" } };

  /** Runs a sign-in the user has not approved yet; `renew` answers each one-second renewal. */
  function pendingSignIn(renew: (count: number) => Renewal | Promise<Renewal>, ttlMs = 600_000) {
    vi.useFakeTimers({ now: Date.parse("2026-08-29T23:30:00.000Z") });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    loginCursor.mockImplementation(
      (input: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          input.signal.addEventListener("abort", () => reject(new Error("canceled")), {
            once: true,
          });
        }),
    );
    const outcomes: Array<Record<string, unknown>> = [];
    let renewals = 0;
    const admin = {
      from: () => ({
        update: (values: Record<string, unknown>) => {
          const isRenewal = Object.keys(values).join() === "claimed_at";
          if (!isRenewal) outcomes.push(values);
          const result = isRenewal ? renew(++renewals) : renewed;
          const builder = {
            eq: () => builder,
            in: () => builder,
            lt: () => builder,
            maybeSingle: async () => result,
            select: () => builder,
            then: (resolve: (value: unknown) => void) => resolve(result),
          };
          return builder;
        },
        // Reads whether a renewal that changed no row still holds the claim.
        select: () => {
          const builder = {
            eq: () => builder,
            in: () => builder,
            maybeSingle: async () => ({ data: null, error: null }),
          };
          return builder;
        },
      }),
    };
    const shutdown = new AbortController();
    const done = processClaimedCursorAuthFlow(
      admin as never,
      { expires_at: new Date(Date.now() + ttlMs).toISOString(), id: "flow-1" },
      "worker-1:claim-1",
      shutdown.signal,
    );
    return { done, outcomes, shutdown };
  }

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["returns an error", () => failed],
    ["throws", () => Promise.reject(new Error("socket closed"))],
  ])("keeps the sign-in open when one renewal %s", async (_label, fail) => {
    const { done, outcomes, shutdown } = pendingSignIn((count) => (count === 3 ? fail() : renewed));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcomes).toEqual([]);
    shutdown.abort();
    await done;
  });

  it.each([
    ["fail", (): Renewal => failed],
    ["hang", () => new Promise<Renewal>((resolve) => setTimeout(() => resolve(failed), 30_000))],
  ])("releases the flow before its lease lapses when all renewals %s", async (_label, renew) => {
    const { done, outcomes } = pendingSignIn(renew);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(CURSOR_AUTH_FLOW_LEASE_MS - 10_001);
    expect(outcomes).toEqual([release]);
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(outcomes).toEqual([release]);
  });

  it("never moves the lease back when a slow renewal lands after newer ones", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-08-29T23:30:00.000Z") });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let signal: AbortSignal | undefined;
    loginCursor.mockImplementation(
      (input: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          signal = input.signal;
          input.signal.addEventListener("abort", () => reject(new Error("canceled")), {
            once: true,
          });
        }),
    );
    const row = {
      claimed_at: new Date().toISOString(),
      claimed_by: "worker-1:claim-1",
      id: "flow-1",
    };
    const leases: string[] = [];
    let renewals = 0;
    /** Applies one statement to the row when it reaches the database. */
    const statement = (values: Record<string, unknown> | null) => {
      let olderThan: string | null = null;
      const delayMs = values && ++renewals === 1 ? 5_500 : 0;
      const run = async () => {
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (olderThan !== null && !(row.claimed_at < olderThan)) return { data: null, error: null };
        if (values) Object.assign(row, values);
        if (values?.claimed_at) leases.push(row.claimed_at);
        return { data: { id: row.id }, error: null };
      };
      const builder = {
        eq: () => builder,
        in: () => builder,
        lt: (_column: string, value: string) => {
          olderThan = value;
          return builder;
        },
        maybeSingle: run,
        select: () => builder,
        then: (resolve: (value: unknown) => void) => void run().then(resolve),
      };
      return builder;
    };
    const shutdown = new AbortController();
    const done = processClaimedCursorAuthFlow(
      {
        from: () => ({
          select: () => statement(null),
          update: (values: Record<string, unknown>) => statement(values),
        }),
      } as never,
      { expires_at: new Date(Date.now() + 600_000).toISOString(), id: "flow-1" },
      "worker-1:claim-1",
      shutdown.signal,
    );
    await vi.advanceTimersByTimeAsync(8_000);
    expect(leases.length).toBeGreaterThan(5);
    expect(leases).toEqual([...leases].sort());
    // The late renewal changed no row, but the claim is still this worker's.
    expect(signal?.aborted).toBe(false);
    shutdown.abort();
    await done;
  });

  it("stops at once when the claim is gone, without reporting an expiry", async () => {
    const { done, outcomes } = pendingSignIn(() => ({ data: null, error: null }));
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    // The claimed_by filter makes this a no-op once another worker holds the flow.
    expect(outcomes).toEqual([release]);
  });

  it("still expires a sign-in that nobody approves in time", async () => {
    const { done, outcomes } = pendingSignIn(() => renewed, 20_000);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(outcomes).toEqual([{ error_message: "Cursor sign-in expired.", status: "expired" }]);
  });
});

describe("startCursorAuthProcessor request budget", () => {
  it("sends one request per poll while idle", async () => {
    vi.useFakeTimers();
    const { admin, from, requests } = countingAdmin();
    const processor = startCursorAuthProcessor(admin, "worker-1");

    await vi.advanceTimersByTimeAsync(60_000);
    await processor.stop();

    // One immediate poll plus one per second: 61 requests in an idle minute,
    // down from three per poll before the claim moved into one RPC.
    expect(requests).toHaveLength(61);
    expect(new Set(requests)).toEqual(new Set(["rpc:claim_next_cursor_auth_flow"]));
    expect(from).not.toHaveBeenCalled();
  });

  it("starts a newly created flow on the next one-second poll", async () => {
    vi.useFakeTimers();
    const pending: Array<{ id: string; expires_at: string }> = [];
    const { admin, updates } = countingAdmin(pending);
    loginCursor.mockImplementation(
      (input: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          input.signal.addEventListener("abort", () => reject(new Error("canceled")), {
            once: true,
          });
        }),
    );
    const processor = startCursorAuthProcessor(admin, "worker-1");

    await vi.advanceTimersByTimeAsync(5_250);
    expect(loginCursor).not.toHaveBeenCalled();
    pending.push({ id: "flow-1", expires_at: new Date(Date.now() + 600_000).toISOString() });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(loginCursor).toHaveBeenCalledTimes(1);

    await processor.stop();
    expect(updates.at(-1)).toMatchObject({ claimed_by: null, status: "starting" });
  });
});
