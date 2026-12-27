import type { SupabaseClient } from "@supabase/supabase-js";

import { createGitHubConnectorOutboundAdapter } from "@/features/github/connector-outbound";
import { reconcileLinearLinkedOutcomes } from "@/lib/connectors/linear-outcomes";
import { drainConnectorOutboundDeliveries } from "@/lib/connectors/outbound";
import { drainSlackConnectorEvents } from "@/lib/connectors/slack/intake";
import { createSlackConnectorOutboundAdapter } from "@/lib/connectors/slack/outbound";
import { drainSlackReviewActionBatch } from "@/lib/connectors/slack/review-actions";
import type { Database } from "@/lib/supabase/database.types";

import type { TimerTaskTracker } from "./shutdown";
import { createSlackInboxMaintenance } from "./slack-inbox";

/**
 * Returns the poll-timer tick for connector work a person is waiting for:
 * Slack mentions and review actions, and replies to Slack, GitHub and Linear.
 * Each queue drains on its own, one drain at a time, so a slow provider delays
 * only its own queue.
 */
export function createConnectorDrains(
  admin: SupabaseClient<Database>,
  context: { isShuttingDown: () => boolean; timerTasks: Pick<TimerTaskTracker, "run"> },
) {
  const { isShuttingDown } = context;
  // An outbound drain runs until nothing is ready, so there is no next batch to ask for.
  const outbound = (label: string, drain: () => Promise<number>) =>
    createSlackInboxMaintenance({
      ...context,
      label,
      drainBatch: async () => {
        await drain();
        return false;
      },
    });
  const drains = [
    createSlackInboxMaintenance({
      ...context,
      drainBatch: () => drainSlackConnectorEvents(admin, { isShuttingDown }),
    }),
    createSlackInboxMaintenance({
      ...context,
      label: "Slack review actions",
      drainBatch: async () =>
        (await drainSlackReviewActionBatch(admin, { isShuttingDown })).hasMore,
    }),
    outbound("Slack connector outbox", () =>
      drainConnectorOutboundDeliveries(admin, createSlackConnectorOutboundAdapter(admin), {
        isShuttingDown,
      }),
    ),
    outbound("GitHub connector outbound", () =>
      drainConnectorOutboundDeliveries(admin, createGitHubConnectorOutboundAdapter(admin), {
        isShuttingDown,
      }),
    ),
    outbound("Linear linked outcomes", () =>
      reconcileLinearLinkedOutcomes(admin, { isShuttingDown }),
    ),
  ];
  return () => drains.forEach((drain) => drain());
}
