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

const slackId = (prefix: string) =>
  fc.stringMatching(/^[A-Z0-9]{2,10}$/).map((tail) => prefix + tail);
const userIds = fc.array(fc.constantFrom("U01BOT", "U02BOT", "W03BOT", "U04BOT"), { maxLength: 5 });
/** A Slack event and the bot users it revokes: null for all of them, [] for none. */
const event = fc.oneof(
  fc.record({ body: fc.constant({ type: "app_uninstalled" }), revokes: fc.constant(null) }),
  fc
    .record({ bot: userIds, oauth: userIds })
    .map((tokens) => ({ body: { type: "tokens_revoked", tokens }, revokes: tokens.bot })),
  fc.record({ oauth: userIds }).map((tokens) => ({
    body: { type: "tokens_revoked", tokens },
    revokes: [] as string[],
  })),
  fc
    .oneof(
      fc.constantFrom("app_mention", "message", "team_join", "app_home_opened", "channel_deleted"),
      fc.stringMatching(/^[a-z_]{1,20}$/),
    )
    .filter((type) => type !== "app_uninstalled" && type !== "tokens_revoked")
    .chain((type) =>
      fc.record({
        body: fc.record({
          type: fc.constant(type),
          user: fc.constant("UREQUESTER"),
          channel: fc.constant("CTEST01"),
          text: fc.constantFrom("app_uninstalled", "Review this"),
          ts: fc.constant("1783900010.000001"),
          tokens: userIds.map((bot) => ({ bot })),
        }),
        revokes: fc.constant([] as string[]),
      }),
    ),
);

describe("Slack event invariants", () => {
  // Fix: caa19e1a (#1284)
  it("asks the database to revoke the team's installations for app_uninstalled and for tokens_revoked naming bot tokens, and for no other event", async () => {
    await fc.assert(
      fc.asyncProperty(
        event,
        slackId("T"),
        fc.option(fc.integer({ min: 1, max: 2_000_000_000 }), { nil: undefined }),
        fc.boolean(),
        async ({ body, revokes }, team, sentAt, fails) => {
          rpc.mockReset().mockReturnValue({
            abortSignal: async () => ({ data: null, error: fails ? { code: "55P03" } : null }),
          });

          const response = await POST(
            signed({
              type: "event_callback",
              team_id: team,
              api_app_id: fixture.appId,
              event_id: "EvTEST01",
              ...(sentAt === undefined ? {} : { event_time: sentAt }),
              event: body,
            }),
          );

          const asked = rpc.mock.calls.filter(
            ([name]) => name === "revoke_slack_connector_installations",
          );
          if (revokes !== null && revokes.length === 0) {
            expect(asked).toEqual([]);
            return;
          }
          expect(asked).toEqual([
            [
              "revoke_slack_connector_installations",
              {
                p_team_id: team,
                p_app_id: fixture.appId,
                ...(revokes ? { p_bot_user_ids: [...new Set(revokes)] } : {}),
                ...(sentAt === undefined
                  ? {}
                  : { p_event_time: new Date(sentAt * 1000).toISOString() }),
              },
            ],
          ]);
          // Slack sends the event again only when it was not accepted.
          expect(response.status).toBe(fails ? 503 : 200);
        },
      ),
      { numRuns: 200 },
    );
  });
});
