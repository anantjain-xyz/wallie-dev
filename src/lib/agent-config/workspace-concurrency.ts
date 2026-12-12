import { z } from "zod";

import {
  agentConfigValueSchemas,
  DEFAULT_WORKSPACE_CONCURRENCY_LIMIT,
} from "@/lib/agent-config/contracts";

/**
 * The agent concurrency limit is one workspace setting: the job claim counts
 * every running job in the workspace, across all factories, against the
 * workspace's `workspace_agent_config` `concurrency_limit` row. Saving it takes
 * effect on the next claim; no factory draft or publish is involved. `null`
 * clears the row so the worker default applies.
 */
export const WORKSPACE_CONCURRENCY_CONFIG_KEY = "concurrency_limit";

export const workspaceConcurrencyUpdateSchema = z
  .object({ concurrencyLimit: agentConfigValueSchemas.concurrency_limit.nullable() })
  .strict();

export const workspaceConcurrencyResponseSchema = z.object({
  concurrencyLimit: agentConfigValueSchemas.concurrency_limit.nullable(),
  defaultConcurrencyLimit: z.number().int().positive(),
});

export type WorkspaceConcurrencySetting = z.infer<typeof workspaceConcurrencyResponseSchema>;

/** Read a stored `value_json`; anything but a valid limit reads as unset. */
export function workspaceConcurrencySetting(valueJson: unknown): WorkspaceConcurrencySetting {
  const parsed = agentConfigValueSchemas.concurrency_limit.safeParse(valueJson);
  return {
    concurrencyLimit: parsed.success ? parsed.data : null,
    defaultConcurrencyLimit: DEFAULT_WORKSPACE_CONCURRENCY_LIMIT,
  };
}
