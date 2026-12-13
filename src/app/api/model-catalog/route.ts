import { NextResponse } from "next/server";

import {
  providerModelCatalogResponseSchema,
  toProviderModelCatalogEntry,
} from "@/lib/agent-config/provider-model-catalog";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const privateCache = { "Cache-Control": "private, max-age=300" };
const noStore = { "Cache-Control": "private, no-store" };

/**
 * The global OpenRouter model catalog for the model pickers. Public provider
 * data, read with the signed-in user's client through the
 * `list_provider_model_catalog` RPC; no workspace data passes through it.
 */
export async function GET() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to list models." },
      { headers: noStore, status: 401 },
    );
  }

  const { data, error } = await supabase.rpc("list_provider_model_catalog");
  if (error || !Array.isArray(data)) {
    return NextResponse.json(
      { error: "Wallie could not load the model catalog right now." },
      { headers: noStore, status: 500 },
    );
  }

  const body = providerModelCatalogResponseSchema.parse({
    models: data.map(toProviderModelCatalogEntry),
  });
  return NextResponse.json(body, { headers: privateCache });
}
