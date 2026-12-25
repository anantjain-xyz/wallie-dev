import "server-only";

import { z } from "zod/v4";

import { buildSlackClarificationModal } from "./interactions";

const openedView = z.object({
  ok: z.literal(true),
  view: z.object({ id: z.string().regex(/^V[A-Z0-9]{2,63}$/) }),
});

export async function openSlackClarificationModal(
  input: {
    botAccessToken: string;
    triggerId: string;
    targetId: string;
    bindingNonce: string;
    signal?: AbortSignal;
  },
  fetcher: typeof fetch = fetch,
) {
  const deadline = AbortSignal.timeout(1_800);
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  const response = await fetcher("https://slack.com/api/views.open", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.botAccessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      trigger_id: input.triggerId,
      view: buildSlackClarificationModal(input.targetId, input.bindingNonce),
    }),
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error("Slack could not open the clarification form.");
  const opened = openedView.safeParse(await response.json().catch(() => null));
  if (!opened.success) throw new Error("Slack did not confirm the clarification form.");
  return opened.data.view.id;
}

/** Shows a message only to the person who pressed a button, and keeps the card. */
export async function replyToSlackInteraction(
  input: { responseUrl: string; threadTs: string | null; text: string; signal: AbortSignal },
  fetcher: typeof fetch = fetch,
) {
  const response = await fetcher(input.responseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      response_type: "ephemeral",
      replace_original: false,
      text: input.text,
      ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
    }),
    redirect: "error",
    signal: input.signal,
  });
  if (!response.ok) throw new Error("Slack did not accept the reply.");
}
