import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import {
  CURSOR_AUTH_FLOW_LEASE_MS,
  processClaimedCursorAuthFlow,
} from "@/lib/cursor/auth-processor";
import type { Database } from "@/lib/supabase/database.types";

const loginCursor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cursor/login-native", () => ({
  DEFAULT_LOGIN_API_KEY_TTL_MS: 7_776_000_000,
  loginCursor,
}));
vi.mock("@/lib/secrets/crypto", () => ({
  encryptSecretValue: (value: string) => `encrypted:${value}`,
}));

const flowId = "00000000-0000-4000-8000-000000000001";
const TICK_MS = 50;

/** How the database answers one write: done, a claim someone else took meanwhile, or a failure. */
type Answer = { result: "done" | "lost" | "refused" | "unreachable"; latencyMs: number };
type Login = {
  onLoginUrl: (url: string) => Promise<void> | void;
  signal: AbortSignal;
  /** Waits like the CLI's polling: rejects as soon as the signal aborts. */
  poll: (forMs: number) => Promise<void>;
};
type Write = {
  /** `read` asks whether this worker still holds the claim. */
  kind: "url" | "renewal" | "read" | "status" | "complete";
  body: Record<string, unknown>;
  /** The filters that choose the row a write changes. */
  row: Record<string, string>;
};

const done: Answer = { result: "done", latencyMs: 0 };
const wait = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

/**
 * Runs one claimed sign-in on the real Supabase client over a scripted
 * database, so a query that nobody awaits is never sent, as in production.
 */
async function signIn(script: {
  /** What the Cursor login does. Like the real one, it waits out onLoginUrl even when aborted. */
  login: (login: Login) => Promise<void>;
  url?: Answer;
  renewals?: readonly Answer[];
  status?: Answer;
  expiresInMs?: number;
  shutdownSignal?: AbortSignal;
}) {
  const writes: Write[] = [];
  const answered: Write[] = [];
  let renewals = 0;
  // The claimed row: a lost claim stays lost, and a renewal never moves the lease back.
  let held = true;
  let claimedAt = new Date().toISOString();
  const changesRow = ({ kind, body, row }: Write) => {
    if (!held) return false;
    if (kind !== "renewal") return true;
    if (row.claimed_at && !(claimedAt < row.claimed_at.replace(/^lt\./, ""))) return false;
    claimedAt = String(body.claimed_at);
    return true;
  };
  const answerTo = (kind: Write["kind"]) => {
    if (kind === "url") return script.url ?? done;
    if (kind === "renewal") return script.renewals?.[renewals++] ?? done;
    return (kind === "status" && script.status) || done;
  };
  const admin = createClient<Database>("https://cursor.fixture.test", "service-fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const body = JSON.parse((init?.body as string | null) ?? "{}") as Record<string, unknown>;
        const kind =
          init?.method === "GET"
            ? "read"
            : "p_flow_id" in body
              ? "complete"
              : body.status === "prompted"
                ? "url"
                : "status" in body
                  ? "status"
                  : "renewal";
        const row = Object.fromEntries(new URL(String(input)).searchParams);
        const write = { kind, body, row } satisfies Write;
        writes.push(write);
        const { result, latencyMs } = answerTo(kind);
        await wait(latencyMs);
        answered.push(write);
        if (result === "unreachable") throw new TypeError("fetch failed");
        if (result === "refused")
          return Response.json({ code: "XX000", message: "fixture" }, { status: 400 });
        if (result === "lost") held = false;
        const changed = changesRow(write);
        if (kind === "complete") return Response.json(changed);
        return Response.json(changed ? [{ id: flowId }] : []);
      },
    },
  });
  loginCursor.mockImplementation(async (options: Omit<Login, "poll">) => {
    const { signal } = options;
    const poll = (forMs: number) =>
      new Promise<void>((resolve, reject) => {
        const stop = () => reject(new Error("Login aborted."));
        if (signal.aborted) return stop();
        signal.addEventListener("abort", stop, { once: true });
        setTimeout(resolve, forMs);
      });
    await script.login({ ...options, poll });
    signal.throwIfAborted();
    return { apiKey: "key", apiKeyExpiresAtMs: 4_102_444_800_000, email: "ada@example.test" };
  });

  let settled = false;
  const processed = processClaimedCursorAuthFlow(
    admin,
    {
      id: flowId,
      expires_at: new Date(Date.now() + (script.expiresInMs ?? 600_000)).toISOString(),
    },
    "worker-1:claim",
    script.shutdownSignal,
  ).finally(() => {
    settled = true;
  });
  processed.catch(() => undefined);
  for (let step = 0; step < 600 && !settled; step++) {
    for (let turn = 0; turn < 6 && !settled; turn++)
      await new Promise((resolve) => setImmediate(resolve));
    if (!settled) await vi.advanceTimersByTimeAsync(TICK_MS);
  }
  const pending = writes.length - answered.length;
  await processed;
  const of = (kind: Write["kind"]) =>
    writes.filter((write) => write.kind === kind).map((write) => write.body);
  return { of, pending, writes };
}

const latency = fc.integer({ min: 0, max: 25 }).map((tenths) => tenths * 100);
const answer = (results: readonly Answer["result"][]) =>
  fc.record({ result: fc.constantFrom(...results), latencyMs: latency });

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  loginCursor.mockReset();
});

describe("Cursor sign-in invariants", () => {
  // Fix: e3a2e0d8 (#386)
  it("stores every login URL on the claimed flow before its handler settles, and ends the sign-in as an error when that write fails or finds the claim lost", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.webUrl({ withQueryParameters: true }),
        answer(["done", "done", "lost", "refused", "unreachable"]),
        async (loginUrl, url) => {
          let storedWhenSettled = false;
          let aborted: boolean | null = null;
          const { of, writes } = await signIn({
            url,
            login: async ({ onLoginUrl, signal }) => {
              const started = Date.now();
              await onLoginUrl(loginUrl);
              storedWhenSettled = Date.now() - started >= url.latencyMs;
              aborted = signal.aborted;
            },
          });

          expect(of("url")).toEqual([{ login_url: loginUrl, status: "prompted" }]);
          expect(writes.find(({ kind }) => kind === "url")?.row).toMatchObject({
            id: `eq.${flowId}`,
            claimed_by: "eq.worker-1:claim",
          });
          expect(storedWhenSettled).toBe(true);
          expect(aborted, "aborted").toBe(url.result !== "done");
          if (url.result === "done") {
            expect(of("complete")).toHaveLength(1);
            expect(of("status")).toEqual([]);
          } else {
            expect(of("complete")).toEqual([]);
            expect(of("status")).toEqual([expect.objectContaining({ status: "error" })]);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 713e139a (#564)
  it("completes a sign-in through failed claim renewals, but not once its claim is lost or has gone a whole lease unrenewed, and has no request in flight when it returns", async () => {
    await fc.assert(
      fc.asyncProperty(
        latency,
        fc.array(latency, { minLength: 25, maxLength: 25 }),
        // From some renewal on, this many in a row fail.
        fc.record({
          from: fc.integer({ min: 0, max: 3 }),
          count: fc.oneof(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 16, max: 20 })),
          result: fc.constantFrom("refused" as const, "unreachable" as const),
        }),
        // Another worker takes the claim before this renewal arrives.
        fc.oneof(
          { weight: 2, arbitrary: fc.constant(null) },
          { weight: 1, arbitrary: fc.integer({ min: 0, max: 20 }) },
        ),
        // The member approves in the browser this long after the URL is stored.
        fc
          .oneof(fc.integer({ min: 0, max: 220 }), fc.integer({ min: 170, max: 220 }))
          .map((tenths) => tenths * 100 + TICK_MS),
        async (urlLatency, latencies, outage, lostAt, approvedAfter) => {
          const renewals = latencies.map((latencyMs, index): Answer => {
            if (index === lostAt) return { result: "lost", latencyMs };
            const fails = index >= outage.from && index < outage.from + outage.count;
            return { result: fails ? outage.result : "done", latencyMs };
          });
          const { of, pending } = await signIn({
            url: { result: "done", latencyMs: urlLatency },
            renewals,
            login: async ({ onLoginUrl, poll }) => {
              await onLoginUrl("https://cursor.example.test/login");
              await poll(approvedAfter);
            },
          });

          // Renewals go out every second from the start of the sign-in. One that
          // succeeds extends the lease from when it was sent.
          const loginEnds = urlLatency + approvedAfter;
          const answers = renewals
            .map(({ result, latencyMs }, index) => ({
              result,
              sent: (index + 1) * 1_000,
              at: (index + 1) * 1_000 + latencyMs,
            }))
            .filter(({ at }) => at <= loginEnds)
            .sort((left, right) => left.at - right.at);
          const lost = answers.some(({ result }) => result === "lost");
          let leasedFrom = 0;
          let oldest = 0;
          for (const { result, sent, at } of answers) {
            oldest = Math.max(oldest, at - leasedFrom);
            if (result === "done") leasedFrom = Math.max(leasedFrom, sent);
          }
          oldest = Math.max(oldest, loginEnds - leasedFrom);

          const completed = of("complete").length;
          const lapsed = oldest >= CURSOR_AUTH_FLOW_LEASE_MS;
          // In the last two seconds of a lease the worker may already have given up.
          const safe = oldest < CURSOR_AUTH_FLOW_LEASE_MS - 2_000;
          if (lost || lapsed) expect(completed, "completed").toBe(0);
          else if (safe) expect(completed, "completed").toBe(1);
          // Whatever is written after the claim is lost changes no row.
          if (!lost)
            expect(of("status").map((body) => body.status)).toEqual(completed ? [] : ["starting"]);
          expect(pending, "requests in flight at return").toBe(0);
        },
      ),
      { numRuns: 120 },
    );
  });

  // Fix: 75c66ee7 (#1156)
  it("warns once with the flow id when it cannot record how an incomplete sign-in ended, whether released, expired or failed", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("released", "expired", "error"),
        answer(["done", "refused", "unreachable"]),
        async (ending, status) => {
          warn.mockClear();
          const shutdown = new AbortController();
          const { of } = await signIn({
            status,
            expiresInMs: ending === "expired" ? 500 : 60_000,
            shutdownSignal: shutdown.signal,
            login: async ({ poll }) => {
              await poll(200);
              if (ending === "error") throw new Error("Cursor refused.");
              if (ending === "released") shutdown.abort();
              await poll(120_000);
            },
          });

          expect(of("status").map((body) => body.status)).toEqual([
            ending === "released" ? "starting" : ending,
          ]);
          const reported = warn.mock.calls.filter(([message]) =>
            String(message).includes("could not record"),
          );
          expect(reported).toEqual(
            status.result === "done"
              ? []
              : [[expect.any(String), expect.objectContaining({ flowId })]],
          );
        },
      ),
      { numRuns: 40 },
    );
  });
});
