import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { createConnectorDrains } from "./connector-drains";
import { createTimerTaskTracker } from "./shutdown";

const outbound = (provider: string) => ["claim_connector_outbound_delivery", provider];
const probes = [
  ["claim_slack_connector_event", undefined],
  ["claim_slack_review_action", undefined],
  outbound("slack"),
  outbound("github"),
  outbound("linear"),
];

function setup(answer: (name: string, provider?: string) => Promise<unknown[]>) {
  const calls: Array<[string, string | undefined]> = [];
  const admin = {
    rpc(name: string, args?: { p_provider?: string }) {
      calls.push([name, args?.p_provider]);
      const data = answer(name, args?.p_provider);
      return { abortSignal: async () => ({ data: await data, error: null }) };
    },
  } as unknown as SupabaseClient<Database>;
  let shuttingDown = false;
  const timerTasks = createTimerTaskTracker();
  const tick = createConnectorDrains(admin, { isShuttingDown: () => shuttingDown, timerTasks });
  return { calls, tick, timerTasks, shutDown: () => (shuttingDown = true) };
}

it("asks each connector queue for work once per tick when nothing is waiting", async () => {
  const { calls, tick, timerTasks } = setup(async () => []);

  tick();
  await timerTasks.waitForIdle();

  expect(calls).toEqual(expect.arrayContaining(probes));
  expect(calls).toHaveLength(probes.length);
});

it("runs one drain per queue at a time while the other queues keep draining", async () => {
  const slackReply = Promise.withResolvers<unknown[]>();
  const { calls, tick, timerTasks } = setup(async (name, provider) =>
    name === "claim_connector_outbound_delivery" && provider === "slack" ? slackReply.promise : [],
  );

  tick();
  await vi.waitFor(() => expect(calls).toHaveLength(probes.length));
  await new Promise((resolve) => setImmediate(resolve));
  tick();
  await vi.waitFor(() => expect(calls).toHaveLength(2 * probes.length - 1));
  expect(calls.filter(([, provider]) => provider === "slack")).toHaveLength(1);

  slackReply.resolve([]);
  await timerTasks.waitForIdle();
});

it("claims nothing after shutdown starts", async () => {
  const { calls, tick, timerTasks, shutDown } = setup(async () => []);

  shutDown();
  tick();
  await timerTasks.waitForIdle();

  expect(calls).toEqual([]);
});
