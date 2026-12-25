import { createHmac } from "node:crypto";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
const fixture = vi.hoisted(() => ({ appId: "ATEST01", secret: "local-event-secret" }));
vi.mock("@/env/server", () => ({
  parseServerEnv: () => ({ SLACK_APP_ID: fixture.appId, SLACK_SIGNING_SECRET: fixture.secret }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));

import { POST } from "./route";

/** Slack sends an event again when it has no answer after this long. */
const SLACK_LIMIT_MS = 3_000;
const NEVER = Number.POSITIVE_INFINITY;
/** The one write that makes each kind of event durable. */
const STORES = ["enqueue_slack_connector_event", "revoke_slack_connector_installations"];

function signed(event: unknown) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({
    type: "event_callback",
    team_id: "TTEST01",
    api_app_id: fixture.appId,
    event_id: "EvTEST01",
    event,
  });
  const digest = createHmac("sha256", fixture.secret).update(`v0:${timestamp}:${body}`);
  return new Request("https://wallie.test/api/slack/events", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Slack-Request-Timestamp": timestamp,
      "X-Slack-Signature": `v0=${digest.digest("hex")}`,
    },
    body,
  });
}

/** Settles after `delay`, or with an error once the caller gives up, as supabase-js does. */
function answerAfter(delay: number, signal?: AbortSignal | null) {
  return new Promise<{ data: unknown; error: { code: string } | null }>((resolve) => {
    if (delay !== NEVER) setTimeout(() => resolve({ data: [], error: null }), delay);
    signal?.addEventListener("abort", () => resolve({ data: null, error: { code: "" } }));
  });
}

const message = {
  channel: "CTEST01",
  text: "<@UBOT01> look at this",
  ts: "1783900010.000001",
  user: "UREQUESTER",
};
const event = fc.oneof(
  fc
    .record({
      type: fc.constantFrom("app_mention", "message"),
      thread: fc.option(fc.constant("1783900000.000001"), { nil: undefined }),
      text: fc.string({ minLength: 1, maxLength: 200 }).filter((text) => text.trim() !== ""),
    })
    .map(({ thread, ...rest }) => ({ ...message, ...rest, thread_ts: thread })),
  fc.constant({ type: "app_uninstalled" }),
  fc.constant({ type: "tokens_revoked", tokens: { bot: ["UBOT01"] } }),
);
const delay = fc.oneof(
  fc.integer({ min: 0, max: 2_500 }),
  fc.integer({ min: 2_700, max: 60_000 }),
  fc.constant(NEVER),
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Slack event acknowledgement", () => {
  // Fix: ada91ccb (#14)
  it("reaches Slack within 3 seconds and as soon as the event is stored, however long the database, Slack and any later work take", async () => {
    await fc.assert(
      fc.asyncProperty(event, delay, delay, async (body, storing, later) => {
        vi.useFakeTimers();
        vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
          const controller = new AbortController();
          setTimeout(() => controller.abort(), ms);
          return controller.signal;
        });
        rpc.mockReset().mockImplementation((name: string) => ({
          abortSignal: (signal: AbortSignal) =>
            answerAfter(STORES.includes(name) ? storing : later, signal),
        }));
        vi.stubGlobal("fetch", () => answerAfter(later));

        const started = Date.now();
        let answer: { after: number; status: number } | null = null;
        void POST(signed(body)).then(({ status }) => {
          answer = { after: Date.now() - started, status };
        });
        await vi.advanceTimersByTimeAsync(SLACK_LIMIT_MS);

        const stored = storing < SLACK_LIMIT_MS - 400;
        expect(answer, `no answer after ${SLACK_LIMIT_MS} ms`).not.toBeNull();
        expect(answer).toMatchObject(stored ? { after: storing, status: 200 } : { status: 503 });
        await vi.runAllTimersAsync();
      }),
      { numRuns: 150 },
    );
  });
});
