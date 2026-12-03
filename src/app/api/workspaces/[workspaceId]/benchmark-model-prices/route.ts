import { NextResponse } from "next/server";

import {
  BENCHMARK_MODEL_PRICE_COLUMNS,
  benchmarkModelPriceQuerySchema,
  benchmarkModelPriceUpdateSchema,
  mapBenchmarkModelPrice,
  type BenchmarkModelPriceRow,
} from "@/lib/benchmark-model-prices/contracts";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById, type WorkspaceAccessContext } from "@/lib/workspaces/access";

type RouteContext = { params: Promise<{ workspaceId: string }> };

const noStore = { "Cache-Control": "private, no-store" };

function canManage({ currentMember }: WorkspaceAccessContext) {
  return currentMember.role === "owner" || currentMember.role === "admin";
}

/** Reads one exact revision through RLS with text casts, so prices stay exact. */
function readRevision({ supabase, workspace }: WorkspaceAccessContext, revisionId: string) {
  return supabase
    .from("benchmark_model_price_revisions")
    .select(BENCHMARK_MODEL_PRICE_COLUMNS)
    .eq("workspace_id", workspace.id)
    .eq("id", revisionId)
    .maybeSingle<BenchmarkModelPriceRow>();
}

export async function GET(request: Request, context: RouteContext) {
  const { workspaceId } = await context.params;
  const access = await requireWorkspaceAccessById(workspaceId);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  const query = benchmarkModelPriceQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) {
    return NextResponse.json({ error: "A model key is required." }, { status: 400 });
  }
  const { supabase, workspace } = access.context;
  const current = await supabase
    .from("benchmark_model_prices")
    .select("current_revision_id")
    .eq("workspace_id", workspace.id)
    .eq("model_key", query.data.modelKey)
    .maybeSingle();
  const revision = current.data
    ? await readRevision(access.context, current.data.current_revision_id)
    : null;
  if (current.error || revision?.error || (revision && !revision.data)) {
    return NextResponse.json({ error: "Could not load the model price." }, { status: 500 });
  }
  return NextResponse.json(
    {
      price: revision?.data ? mapBenchmarkModelPrice(revision.data) : null,
      canManage: canManage(access.context),
    },
    { headers: noStore },
  );
}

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
  const parsed = benchmarkModelPriceUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid model price." },
      { status: 400 },
    );
  }

  const { cachedInputUsdPerMillion } = parsed.data;
  const { data, error } = await createSupabaseAdminClient().rpc("save_benchmark_model_price", {
    p_workspace_id: access.context.workspace.id,
    p_actor_user_id: access.context.user.id,
    p_model_key: parsed.data.modelKey,
    p_expected_revision: parsed.data.expectedRevision,
    p_input_usd_per_million: parsed.data.inputUsdPerMillion,
    p_output_usd_per_million: parsed.data.outputUsdPerMillion,
    p_source_note: parsed.data.sourceNote,
    // Without a cached price, cached input tokens are billed at the input price.
    ...(cachedInputUsdPerMillion === null
      ? {}
      : { p_cached_input_usd_per_million: cachedInputUsdPerMillion }),
  });
  if (error) {
    if (error.code === "PT409") {
      return NextResponse.json(
        { error: "The model price changed. Reload the saved price before editing again." },
        { status: 409 },
      );
    }
    if (error.code === "42501") {
      return NextResponse.json({ error: "Workspace admin access is required." }, { status: 403 });
    }
    if (error.code === "P0010") {
      return NextResponse.json({ error: "Workspace deletion is in progress." }, { status: 409 });
    }
    if (error.code === "22023" || error.code === "23514") {
      return NextResponse.json({ error: "Invalid model price." }, { status: 400 });
    }
    return NextResponse.json({ error: "Could not save the model price." }, { status: 500 });
  }
  if (!data?.id) {
    return NextResponse.json({ error: "Could not save the model price." }, { status: 500 });
  }

  const saved = await readRevision(access.context, data.id);
  if (saved.error || !saved.data) {
    return NextResponse.json({ error: "Could not load the saved model price." }, { status: 500 });
  }
  return NextResponse.json(
    { price: mapBenchmarkModelPrice(saved.data), canManage: true },
    { headers: noStore },
  );
}
