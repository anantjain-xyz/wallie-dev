import { createHmac } from "node:crypto";

/** The event request Slack would send, signed with the app's secret. */
export function signedSlackEvent(
  secret: string,
  payload: unknown,
  options: { bodyChanged?: boolean; timestamp?: number } = {},
) {
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const body = JSON.stringify(payload);
  const signature = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  return new Request("https://wallie.test/api/slack/events", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Slack-Request-Timestamp": timestamp,
      "X-Slack-Signature": `v0=${signature}`,
    },
    body: options.bodyChanged ? `${body} ` : body,
  });
}
