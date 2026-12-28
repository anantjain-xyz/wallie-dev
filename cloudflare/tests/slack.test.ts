import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sendSlackOutbound } from "@/lib/connectors/slack/outbound-transport";
import { SlackProviderError, verifySlackChannel } from "@/lib/connectors/slack/provider";

// Slack calls used `redirect: "error"`, which workerd rejects while building
// the request. Outbound delivery and inbound channel checks both run here.
const now = Date.parse("2026-11-24T16:00:00Z");
const slackTs = (offsetSeconds: number) => `${now / 1_000 + offsetSeconds}.000001`;
const teamId = "T676700001";
const channelId = "C676700001";
const botUserId = "U676700001";
const botId = "B676700001";
const threadTs = slackTs(-86_400);
const replyTs = slackTs(-55);
const correlationId = "67900000-0000-4000-8000-000000000001";
const redirected = (body: unknown) =>
  Response.json(body, { status: 302, headers: { Location: "https://example.test/elsewhere" } });

/** Build a real Request, as the runtime's fetch does, so workerd validates its options. */
function slack(...responses: Response[]) {
  const requests: Request[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    requests.push(new Request(input, init));
    const response = responses.shift();
    if (!response) throw new Error("Unexpected Slack request.");
    return response;
  });
  return { fetcher, requests };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});

afterEach(() => vi.useRealTimers());

const send = (fetcher: typeof fetch) =>
  sendSlackOutbound(
    {
      botToken: "xoxb-synthetic-credential",
      botUserId,
      teamId,
      channelId,
      threadTs,
      correlationId,
      message: {
        text: "Status from the test fixture",
        blocks: [{ type: "section", text: { type: "mrkdwn", text: "Status" } }],
      },
      originalWriteAuthorizedAt: new Date(now - 60_000).toISOString(),
      deadlineAt: new Date(now + 60_000).toISOString(),
      fetcher,
    },
    new AbortController().signal,
  );
const botIdentity = { ok: true, user_id: botUserId, bot_id: botId, team_id: teamId };

it("verifies the bot and posts an outbound Slack reply in workerd", async () => {
  const { fetcher, requests } = slack(
    Response.json(botIdentity),
    Response.json({
      ok: true,
      channel: channelId,
      ts: replyTs,
      message: {
        type: "message",
        ts: replyTs,
        thread_ts: threadTs,
        bot_id: botId,
        team: teamId,
        blocks: [{ type: "section", block_id: `wallie-delivery-${correlationId}` }],
      },
    }),
  );
  expect(await send(fetcher)).toEqual({ kind: "sent", providerReplyId: replyTs });
  expect(requests.map(({ url, redirect }) => ({ url, redirect }))).toEqual([
    { url: "https://slack.com/api/auth.test", redirect: "manual" },
    { url: "https://slack.com/api/chat.postMessage", redirect: "manual" },
  ]);
});

it("does not post an outbound Slack reply after a redirected bot check in workerd", async () => {
  const { fetcher, requests } = slack(redirected(botIdentity));
  expect(await send(fetcher)).toEqual({ kind: "not_sent" });
  expect(requests).toHaveLength(1);
});

const verify = (fetcher: typeof fetch) =>
  verifySlackChannel(
    { botAccessToken: "xoxb-synthetic-credential", teamId, botUserId, channelId },
    fetcher,
  );
const channel = {
  id: channelId,
  name: "wallie-public",
  is_private: false,
  is_channel: true,
  is_group: false,
  is_im: false,
  is_mpim: false,
  is_archived: false,
  is_member: true,
  is_shared: false,
  context_team_id: teamId,
};

it("verifies a mapped Slack channel in workerd", async () => {
  const { fetcher, requests } = slack(
    Response.json(botIdentity),
    Response.json({ ok: true, channel }),
  );
  expect(await verify(fetcher)).toMatchObject({ id: channelId, name: "wallie-public" });
  expect(requests.map(({ url, redirect }) => ({ url, redirect }))).toEqual([
    { url: "https://slack.com/api/auth.test", redirect: "manual" },
    { url: `https://slack.com/api/conversations.info?channel=${channelId}`, redirect: "manual" },
  ]);
});

it("refuses a redirected Slack channel check in workerd", async () => {
  const { fetcher, requests } = slack(redirected(botIdentity));
  const refusal = await verify(fetcher).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(SlackProviderError);
  expect(refusal).toMatchObject({ reason: "unavailable" });
  expect(requests).toHaveLength(1);
});
