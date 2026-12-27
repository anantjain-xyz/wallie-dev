import { NextResponse } from "next/server";

import { z } from "zod";

import {
  ALLOWED_AGENT_CONFIG_KEYS,
  type AgentConfigKey,
  isAgentConfigKey,
  parseAgentConfigValue,
} from "@/lib/agent-config/contracts";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const batchUpsertEnvelopeSchema = z
  .object({
    config: z.record(z.unknown()),
    workspaceId: z.string().uuid("Workspace id is invalid."),
  })
  .superRefine((value, context) => {
    const keys = Object.keys(value.config);
    if (keys.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one agent configuration field is required.",
        path: ["config"],
      });
    }

    for (const key of keys) {
      if (!isAgentConfigKey(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Field must be one of: ${ALLOWED_AGENT_CONFIG_KEYS.join(", ")}.`,
          path: ["config", key],
        });
      }
    }
  });

export type AgentConfigEntry = {
  key: AgentConfigKey;
  value: unknown;
};

export type BatchUpsertAgentConfigRequest = {
  config: Partial<Record<AgentConfigKey, unknown>>;
  workspaceId: string;
};

export type AgentConfigFieldErrors = Partial<Record<AgentConfigKey, string>>;

export type BatchUpsertAgentConfigResponse = {
  entries: AgentConfigEntry[];
};

export type BatchUpsertAgentConfigErrorResponse = {
  error: string;
  fieldErrors?: AgentConfigFieldErrors;
};

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const envelope = batchUpsertEnvelopeSchema.safeParse(body);

  if (!envelope.success) {
    return NextResponse.json(
      { error: envelope.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 },
    );
  }

  const fieldErrors: AgentConfigFieldErrors = {};
  const entries: AgentConfigEntry[] = [];

  for (const [key, value] of Object.entries(envelope.data.config)) {
    if (!isAgentConfigKey(key)) continue;
    const valueResult = parseAgentConfigValue(key, value);
    if (!valueResult.ok) {
      fieldErrors[key] = valueResult.error;
      continue;
    }
    entries.push({ key, value: valueResult.value });
  }

  if (Object.keys(fieldErrors).length > 0) {
    return NextResponse.json(
      {
        error: "Agent configuration contains invalid fields.",
        fieldErrors,
      } satisfies BatchUpsertAgentConfigErrorResponse,
      { status: 400 },
    );
  }

  const access = await requireWorkspaceAccessById(envelope.data.workspaceId, {
    requireManager: true,
  });

  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const admin = createSupabaseAdminClient();
  // PostgREST sends this bulk upsert as one SQL statement. PostgreSQL executes
  // the entire statement in a transaction, so a constraint failure on any row
  // rolls back every submitted field.
  const { error } = await admin.from("workspace_agent_config").upsert(
    entries.map((entry) => ({
      key: entry.key,
      value_json: entry.value as Json,
      workspace_id: access.context.workspace.id,
    })),
    { onConflict: "workspace_id,key" },
  );

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const response: BatchUpsertAgentConfigResponse = {
    entries,
  };

  return NextResponse.json(response, { status: 200 });
}
