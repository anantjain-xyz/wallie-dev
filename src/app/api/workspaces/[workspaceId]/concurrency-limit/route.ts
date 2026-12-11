import { NextResponse } from "next/server";

import {
  WORKSPACE_CONCURRENCY_CONFIG_KEY,
  workspaceConcurrencySetting,
  workspaceConcurrencyUpdateSchema,
} from "@/lib/agent-config/workspace-concurrency";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ workspaceId: string }> };

const LOAD_ERROR = "Could not load the run concurrency limit.";
const SAVE_ERROR = "Could not save the run concurrency limit.";

/** Any active member can read the workspace limit (RLS scopes the row). */
export async function GET(_request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const { supabase, workspace } = access.context;
  const { data, error } = await supabase
    .from("workspace_agent_config")
    .select("value_json")
    .eq("workspace_id", workspace.id)
    .eq("key", WORKSPACE_CONCURRENCY_CONFIG_KEY)
    .maybeSingle();
  if (error) return NextResponse.json({ error: LOAD_ERROR }, { status: 500 });
  return NextResponse.json(workspaceConcurrencySetting(data?.value_json ?? null));
}

/**
 * Owners and admins save the limit. It applies to the next job claim in every
 * factory of the workspace; there is no draft or publish step. The write goes
 * through the caller's RLS client, whose policies already restrict
 * workspace_agent_config writes to workspace managers.
 */
export async function PUT(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = workspaceConcurrencyUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid concurrency limit." },
      { status: 400 },
    );
  }

  const { supabase, workspace } = access.context;
  const { concurrencyLimit } = parsed.data;
  if (concurrencyLimit === null) {
    const { error } = await supabase
      .from("workspace_agent_config")
      .delete()
      .eq("workspace_id", workspace.id)
      .eq("key", WORKSPACE_CONCURRENCY_CONFIG_KEY);
    if (error) return NextResponse.json({ error: SAVE_ERROR }, { status: 500 });
    return NextResponse.json(workspaceConcurrencySetting(null));
  }

  // Authenticated clients may update value_json but not workspace_id, so an
  // upsert's conflict update is not available: update the row, and insert it
  // when it does not exist yet. A concurrent first save loses the insert race
  // with a unique violation; the retried update then wins.
  for (let attempt = 0; attempt < 2; attempt++) {
    const updated = await supabase
      .from("workspace_agent_config")
      .update({ value_json: concurrencyLimit })
      .eq("workspace_id", workspace.id)
      .eq("key", WORKSPACE_CONCURRENCY_CONFIG_KEY)
      .select("value_json");
    if (updated.error) return NextResponse.json({ error: SAVE_ERROR }, { status: 500 });
    if (updated.data.length)
      return NextResponse.json(workspaceConcurrencySetting(concurrencyLimit));

    const inserted = await supabase.from("workspace_agent_config").insert({
      workspace_id: workspace.id,
      key: WORKSPACE_CONCURRENCY_CONFIG_KEY,
      value_json: concurrencyLimit,
    });
    if (!inserted.error) return NextResponse.json(workspaceConcurrencySetting(concurrencyLimit));
    if (inserted.error.code !== "23505") {
      return NextResponse.json({ error: SAVE_ERROR }, { status: 500 });
    }
  }

  return NextResponse.json({ error: SAVE_ERROR }, { status: 500 });
}
