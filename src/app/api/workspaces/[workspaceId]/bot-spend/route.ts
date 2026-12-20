import { z } from "zod";

import {
  WORKSPACE_BOT_SPEND_ERROR_STATUS,
  type WorkspaceBotSpendErrorCode,
  type WorkspaceBotSpendPayload,
} from "@/features/settings/bot-spend-contracts";
import { workspaceBotSpendLimitsSchema, workspaceBotSpendSchema } from "@/lib/bots/spend-contracts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ workspaceId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const paramsSchema = z.object({ workspaceId: z.string().uuid() });
const MAX_BODY_BYTES = 1024;
const putSchema = z
  .object({
    dailyLimitUsd: z.number().finite().nonnegative().max(1_000_000).nullable(),
    dailyModelCalls: z.number().int().min(0).max(10_000_000),
    expectedRevision: z.number().int().min(0).max(2_147_483_647),
  })
  .strict();

/** SQLSTATEs of the spend RPCs. A workspace the viewer is not an active member of reads as missing. */
function databaseCode(
  code: string | undefined,
  action: "read" | "write",
): WorkspaceBotSpendErrorCode {
  switch (code) {
    case "42501":
      return action === "read" ? "not_found" : "forbidden";
    case "PT409":
      return "stale";
    case "22023":
      return "invalid_limits";
    case "P0010":
      return "workspace_deleting";
    default:
      return "server";
  }
}

const MESSAGES = {
  not_found: "Workspace not found.",
  forbidden: "Workspace owner or admin required.",
  stale: "The limits changed since they were read.",
  invalid_limits:
    "The spend limit must be whole cents from $0.01 to $10,000 or none, and the model call limit 1 to 100,000.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not load or save the bot spending limits.",
} as const satisfies Record<WorkspaceBotSpendErrorCode, string>;

function failure(code: WorkspaceBotSpendErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: WORKSPACE_BOT_SPEND_ERROR_STATUS[code], headers },
  );
}

async function authorize() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return { ok: false, response: failure("unauthenticated") } as const;
  const gated = await enforceRateLimit("workspaceBotSpend", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return { ok: false, response: gated.response } as const;
  }
  return { ok: true, supabase } as const;
}

/**
 * The workspace's bot spending limits, for any active member; for owners and
 * admins also the workspace's bot spend over 24 hours, 7 days and 30 days, in
 * amounts per member only. Both through the viewer's RLS client: the RPCs
 * check membership and role in SQL.
 */
export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;
  const { supabase } = authorized;
  const workspaceId = ids.data.workspaceId;

  const read = await supabase.rpc("get_workspace_bot_spend_limits", {
    p_workspace_id: workspaceId,
  });
  if (read.error) return failure(databaseCode(read.error.code, "read"));
  const limits = workspaceBotSpendLimitsSchema.safeParse(read.data);
  if (!limits.success) return failure("server");

  let spend: WorkspaceBotSpendPayload["spend"] = null;
  if (limits.data.canManage) {
    const view = await supabase.rpc("get_workspace_bot_spend", { p_workspace_id: workspaceId });
    // A role change between the two reads leaves the viewer with the limits only.
    if (view.error && view.error.code !== "42501") return failure("server");
    if (!view.error) {
      const parsed = workspaceBotSpendSchema.safeParse(view.data);
      if (!parsed.success) return failure("server");
      spend = parsed.data;
    }
  }
  const body: WorkspaceBotSpendPayload = {
    limits: { ...limits.data, canManage: spend !== null },
    spend,
  };
  return Response.json(body, { headers });
}

/**
 * Owners and admins set the limits. `expectedRevision` is the revision the
 * viewer read; a save over a newer one is 409 `stale`, and saving the values
 * already in force succeeds. Applies from every member's next model call.
 */
export async function PUT(request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) return failure("invalid_request");
  const input = putSchema.safeParse(raw.body);
  if (!input.success) return failure("invalid_request");
  const authorized = await authorize();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("set_workspace_bot_spend_limits", {
    p_workspace_id: ids.data.workspaceId,
    // Postgres numeric reads a JSON null as SQL null: no dollar limit.
    p_daily_limit_usd: input.data.dailyLimitUsd as number,
    p_daily_model_calls: input.data.dailyModelCalls,
    p_expected_revision: input.data.expectedRevision,
  });
  if (error) return failure(databaseCode(error.code, "write"));
  const limits = workspaceBotSpendLimitsSchema.safeParse(data);
  if (!limits.success) return failure("server");
  return Response.json({ limits: limits.data }, { headers });
}
