import { NextResponse } from "next/server";

import { z } from "zod";

import {
  ALLOWED_AGENT_CONFIG_KEYS,
  UNSET_AGENT_PROVIDER_FALLBACK,
  type AgentConfigKey,
  getRecommendedAgentConfigDefault,
  isAgentConfigKey,
  normalizeAgentProviderName,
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

const defaultsEnvelopeSchema = z.object({
  skipKeys: z
    .array(
      z.enum(ALLOWED_AGENT_CONFIG_KEYS, {
        errorMap: () => ({
          message: `skipKeys must include only: ${ALLOWED_AGENT_CONFIG_KEYS.join(", ")}`,
        }),
      }),
    )
    .optional(),
  workspaceId: z.string().uuid("Workspace id is invalid."),
});

/**
 * Keys "Save recommended defaults" writes. `agent_model` is left unset so the
 * workspace keeps following the recommended model in the model catalog
 * instead of pinning today's recommendation forever.
 */
const RECOMMENDED_DEFAULT_KEYS = ALLOWED_AGENT_CONFIG_KEYS.filter((key) => key !== "agent_model");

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

export type ApplyAgentConfigDefaultsResponse = {
  applied: AgentConfigEntry[];
  skippedKeys: AgentConfigKey[];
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

export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const envelope = defaultsEnvelopeSchema.safeParse(body);

  if (!envelope.success) {
    return NextResponse.json(
      { error: envelope.error.issues[0]?.message ?? "Invalid request." },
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
  const { data, error: loadError } = await admin
    .from("workspace_agent_config")
    .select("key, value_json")
    .eq("workspace_id", access.context.workspace.id);

  if (loadError) {
    return NextResponse.json({ error: loadError.message }, { status: 500 });
  }

  const existingKeys = new Set((data ?? []).map((row) => row.key));
  const skippedKeys = new Set<AgentConfigKey>(envelope.data.skipKeys ?? []);
  const existingProviderRow = (data ?? []).find((row) => row.key === "agent_provider");
  const configuredProvider =
    typeof existingProviderRow?.value_json === "string"
      ? normalizeAgentProviderName(existingProviderRow.value_json)
      : null;
  const defaultsProvider = configuredProvider ?? UNSET_AGENT_PROVIDER_FALLBACK;
  const missingDefaults = RECOMMENDED_DEFAULT_KEYS.filter(
    (key) => !existingKeys.has(key) && !skippedKeys.has(key),
  );

  if (missingDefaults.length === 0) {
    return NextResponse.json(
      { applied: [], skippedKeys: [...skippedKeys] } satisfies ApplyAgentConfigDefaultsResponse,
      { status: 200 },
    );
  }

  const rows = missingDefaults.map((key) => ({
    key,
    value_json: getRecommendedAgentConfigDefault(key, defaultsProvider) as Json,
    workspace_id: access.context.workspace.id,
  }));

  const { error: upsertError } = await admin.from("workspace_agent_config").upsert(rows, {
    onConflict: "workspace_id,key",
  });

  if (upsertError) {
    return NextResponse.json({ error: upsertError.message }, { status: 500 });
  }

  return NextResponse.json(
    {
      applied: missingDefaults.map((key) => ({
        key,
        value: getRecommendedAgentConfigDefault(key, defaultsProvider),
      })),
      skippedKeys: [...skippedKeys],
    } satisfies ApplyAgentConfigDefaultsResponse,
    { status: 200 },
  );
}
