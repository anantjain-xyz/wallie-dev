import { createHmac } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
const fixture = vi.hoisted(() => ({ appId: "ATEST01", secret: "local-event-secret" }));
vi.mock("@/env/server", () => ({
  parseServerEnv: () => ({ SLACK_APP_ID: fixture.appId, SLACK_SIGNING_SECRET: fixture.secret }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));

import { POST } from "./route";

function signed(payload: unknown) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", fixture.secret)
    .update(`v0:${timestamp}:${body}`)
    .digest("hex");
  return new Request("https://wallie.test/api/slack/events", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Slack-Request-Timestamp": timestamp,
      "X-Slack-Signature": `v0=${signature}`,
    },
    body,
  });
}

const complete = {
  channel: "CTEST01",
  text: "<@UBOT01> Review this",
  ts: "1783900010.000001",
  user: "UREQUESTER",
};
type Field = keyof typeof complete;
const fields = Object.keys(complete) as Field[];
/** What stands where a string should: nothing at all, or a value of another type. */
const malformed = fc.constantFrom<unknown[]>(undefined, null, 7, true, {}, ["CTEST01"]);

describe("Slack event payloads", () => {
  // Fix: 4fee73f2 (#58)
  it("of a mention or message are stored only when channel, user, text and timestamp are all strings, and otherwise reach no query", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("app_mention", "message"),
        fc.oneof(
          fc.constant({}),
          fc
            .tuple(fc.subarray(fields, { minLength: 1 }), malformed)
            .map(([broken, value]) => Object.fromEntries(broken.map((field) => [field, value]))),
        ),
        async (type, damage) => {
          rpc.mockReset().mockReturnValue({ abortSignal: async () => ({ error: null }) });
          const response = await POST(
            signed({
              type: "event_callback",
              team_id: "TTEST01",
              api_app_id: fixture.appId,
              event_id: "EvTEST01",
              event: { type, ...complete, ...damage },
            }),
          );

          expect(response.status).toBe(200);
          const queries = rpc.mock.calls.map(([, args]) => args);
          expect(queries).toEqual(
            Object.keys(damage).length > 0
              ? []
              : [
                  expect.objectContaining({
                    p_actor_id: complete.user,
                    p_body: complete.text,
                    p_channel_id: complete.channel,
                    p_message_ts: complete.ts,
                  }),
                ],
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});
