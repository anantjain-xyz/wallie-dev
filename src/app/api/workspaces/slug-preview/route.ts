import { NextResponse } from "next/server";

import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { workspaceSlugPreviewQuerySchema } from "@/lib/workspaces";

const noStore = { "Cache-Control": "private, no-store" };

/**
 * The address a new workspace would get right now for `?slug=`: the slug
 * itself when it is free, otherwise the first free numbered address. Creation
 * still allocates for itself, so this is a preview, not a reservation.
 */
export async function GET(request: Request) {
  const parsed = workspaceSlugPreviewQuerySchema.safeParse(
    new URL(request.url).searchParams.get("slug") ?? "",
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Workspace address is invalid." },
      { headers: noStore, status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json(
      { error: "Sign in before choosing a workspace address." },
      { headers: noStore, status: 401 },
    );
  }

  const { data, error } = await supabase.rpc("preview_workspace_slug", {
    requested_slug: parsed.data,
  });
  if (error || typeof data !== "string") {
    return NextResponse.json(
      { error: "Wallie could not check that address right now." },
      { headers: noStore, status: 500 },
    );
  }

  return NextResponse.json({ requested: parsed.data, resolved: data }, { headers: noStore });
}
