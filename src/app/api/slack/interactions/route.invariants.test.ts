import { createHmac } from "node:crypto";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildSlackClarificationModal,
  slackClarificationAnswerBlockId,
} from "@/lib/connectors/slack/interactions";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
const fixture = vi.hoisted(() => ({ appId: "ATEST01", secret: "local-interaction-secret" }));
vi.mock("@/env/server", () => ({
  parseServerEnv: () => ({ SLACK_APP_ID: fixture.appId, SLACK_SIGNING_SECRET: fixture.secret }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));

import { POST } from "./route";

afterEach(() => vi.unstubAllGlobals());

/** Sends a payload as Slack does: form-encoded and signed. */
function send(payload: unknown) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const digest = createHmac("sha256", fixture.secret).update(`v0:${timestamp}:${body}`);
  return POST(
    new Request("https://wallie.test/api/slack/interactions", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": timestamp,
        "X-Slack-Signature": `v0=${digest.digest("hex")}`,
      },
      body,
    }),
  );
}

type Teams = { installed?: string | null; payload?: string | null; view?: string | null };

function submit(text: string, { installed, payload, view }: Teams, enterprise?: string) {
  const modal = buildSlackClarificationModal(
    "67800000-0000-4000-8000-000000000022",
    "67800000-0000-4000-8000-000000000023",
  );
  const input = modal.blocks[0]!;
  return send({
    type: "view_submission",
    api_app_id: fixture.appId,
    team: payload && { id: payload },
    enterprise: enterprise && { id: enterprise },
    user: { id: "UREVIEWER", team_id: enterprise },
    view: {
      id: "VMODAL01",
      type: modal.type,
      callback_id: modal.callback_id,
      private_metadata: modal.private_metadata,
      team_id: view,
      app_installed_team_id: installed,
      state: {
        values: {
          [input.block_id]: {
            [input.element.action_id]: { type: input.element.type, value: text },
          },
        },
      },
    },
  });
}

const messageTs = "1764000001.000053";

function pressApprove(threadTs: string | undefined, responseUrl: string | undefined) {
  return send({
    type: "block_actions",
    api_app_id: fixture.appId,
    team: { id: "TTEST01" },
    user: { id: "UREVIEWER" },
    container: { type: "message", channel_id: "CTEST01", message_ts: messageTs },
    message: { type: "message", ts: messageTs, thread_ts: threadTs },
    actions: [
      {
        type: "button",
        action_id: "wallie_approve",
        value: "67800000-0000-4000-8000-000000000021",
        action_ts: "1764000002.000055",
      },
    ],
    response_url: responseUrl,
  });
}

function decide(decision: string) {
  rpc.mockReset().mockReturnValue({ abortSignal: async () => ({ data: decision, error: null }) });
}

const answer = fc
  .string({ unit: "grapheme-ascii", minLength: 1, maxLength: 300 })
  .filter((text) => text.trim() !== "");
const slackId = (prefix: string) =>
  fc.stringMatching(/^[A-Z0-9]{2,12}$/).map((tail) => prefix + tail);

describe("Slack clarification answers", () => {
  // Fix: ada91ccb (#14)
  it("tell the person in the modal to open Wallie whenever the answer was not taken because the review moved on or access was denied", async () => {
    await fc.assert(
      fc.asyncProperty(
        answer,
        fc.constantFrom("queued", "replayed", "stale", "denied"),
        async (text, decision) => {
          decide(decision);
          const response = await submit(text, { payload: "TTEST01" });
          expect(response.status).toBe(200);
          const shown = await response.text();
          if (decision === "queued" || decision === "replayed") {
            expect(shown).toBe("");
            return;
          }
          // An empty acknowledgement would close the modal as if the answer had been sent.
          expect(shown, `shown for a ${decision} answer`).not.toBe("");
          expect(JSON.parse(shown)).toEqual({
            response_action: "errors",
            errors: { [slackClarificationAnswerBlockId]: expect.stringMatching(/open wallie/i) },
          });
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: e3005de6
  it("belong to the workspace's team whichever of Slack's three team fields names it, and to no team when none does", async () => {
    const field = fc.constantFrom("named" as const, null, undefined);
    await fc.assert(
      fc.asyncProperty(
        slackId("T"),
        fc.record({ installed: field, payload: field, view: field }),
        fc.option(slackId("E"), { nil: undefined }),
        async (team, fields, enterprise) => {
          decide("queued");
          const name = (value: "named" | null | undefined) => (value === "named" ? team : value);
          const response = await submit(
            "Continue",
            {
              installed: name(fields.installed),
              payload: name(fields.payload),
              view: name(fields.view),
            },
            enterprise,
          );
          const known = Object.values(fields).includes("named");
          expect(rpc.mock.calls.map(([, input]) => input.p_team_id)).toEqual(known ? [team] : []);
          expect(response.status).toBe(known ? 200 : 400);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("Slack approvals", () => {
  const responseUrl = fc
    .stringMatching(/^[A-Za-z0-9/]{1,40}$/)
    .map((path) => `https://hooks.slack.com/actions/${path}`);
  const threadTs = fc.constantFrom("1764000000.000051", undefined);

  it("tell only the person who pressed Approve to open Wallie whenever the approval was not taken, and leave the card in place", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("queued", "replayed", "stale", "denied"),
        responseUrl,
        threadTs,
        async (decision, url, thread) => {
          decide(decision);
          const slack = vi.fn<typeof fetch>(async () => new Response("ok"));
          vi.stubGlobal("fetch", slack);
          const response = await pressApprove(thread, url);
          expect(response.status).toBe(200);
          expect(await response.text()).toBe("");
          const told = slack.mock.calls.map(([to, init]) => ({
            to,
            message: JSON.parse(String(init?.body)),
          }));
          expect(told, `sent for a ${decision} approval`).toEqual(
            decision === "queued" || decision === "replayed"
              ? []
              : [
                  {
                    to: url,
                    message: {
                      response_type: "ephemeral",
                      replace_original: false,
                      text: expect.stringMatching(/not recorded.*open wallie/i),
                      ...(thread ? { thread_ts: thread } : {}),
                    },
                  },
                ],
          );
        },
      ),
      { numRuns: 60 },
    );
  });

  it("are never acknowledged as taken when the refusal cannot be shown, and are never answered outside Slack", async () => {
    const refusedReply = fc.constantFrom<() => Promise<Response>>(
      async () => new Response("expired_url", { status: 404 }),
      async () => new Response(null, { status: 500 }),
      () => Promise.reject(new TypeError("fetch failed")),
    );
    const elsewhere = fc.constantFrom(
      undefined,
      "",
      "http://hooks.slack.com/actions/1",
      "https://hooks.slack.com.example.test/actions/1",
      "https://hooks.slack.com@example.test/actions/1",
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("stale", "denied"),
        fc.oneof(
          fc.tuple(responseUrl, refusedReply, fc.constant(1)),
          fc.tuple(elsewhere, refusedReply, fc.constant(0)),
        ),
        async (decision, [url, reply, calls]) => {
          decide(decision);
          const slack = vi.fn<typeof fetch>(reply);
          vi.stubGlobal("fetch", slack);
          // Slack marks the button as failed for any status but 200.
          expect((await pressApprove(undefined, url)).status).toBe(503);
          expect(slack).toHaveBeenCalledTimes(calls);
        },
      ),
      { numRuns: 60 },
    );
  });
});
