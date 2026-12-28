import { NextResponse } from "next/server";
import { z } from "zod";

import { enforceRateLimit } from "@/lib/rate-limit";
import { isSessionId } from "@/lib/sessions/session-id";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ sessionId: string }> };

const releaseIntent = z.object({ artifactId: z.string().uuid() }).strict();

export type ReviewHoldReleaseResponse = { outcome: "released" } | { error: string };

/**
 * "Open for review now": end an active review-ready hold for the displayed
 * artifact. `release_session_review_hold` enforces the stage's approval rule
 * under the session lock; this route only resolves the caller's membership.
 */
export async function POST(request: Request, { params }: Params) {
  const { sessionId } = await params;
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json<ReviewHoldReleaseResponse>({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = releaseIntent.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Select the held artifact to open for review." },
      { status: 400 },
    );
  }

  if (!isSessionId(sessionId)) {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Session not found" },
      { status: 404 },
    );
  }

  // RLS: a non-member cannot read the session and gets a 404.
  const { data: sessionRow, error: sessionError } = await supabase
    .from("sessions")
    .select("id, workspace_id")
    .eq("id", sessionId)
    .maybeSingle();
  if (sessionError) {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Could not read the session." },
      { status: 500 },
    );
  }
  if (!sessionRow) {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Session not found" },
      { status: 404 },
    );
  }

  const gated = await enforceRateLimit("phaseAction", `${sessionRow.workspace_id}:${user.id}`);
  if (gated.response) return gated.response;

  const member = await supabase
    .from("workspace_members")
    .select("id")
    .eq("workspace_id", sessionRow.workspace_id)
    .eq("user_id", user.id)
    .eq("kind", "human")
    .eq("is_active", true)
    .maybeSingle();
  if (member.error) {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Could not verify workspace access." },
      { status: 500 },
    );
  }
  if (!member.data) {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Active workspace membership is required." },
      { status: 403 },
    );
  }

  const { data, error } = await createSupabaseAdminClient().rpc("release_session_review_hold", {
    p_session_id: sessionRow.id,
    p_workspace_id: sessionRow.workspace_id,
    p_artifact_id: parsed.data.artifactId,
    p_member_id: member.data.id,
  });
  if (error) {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Could not open the review." },
      { status: 500 },
    );
  }
  if (data === "released") {
    return NextResponse.json<ReviewHoldReleaseResponse>({ outcome: "released" });
  }
  if (data === "forbidden") {
    return NextResponse.json<ReviewHoldReleaseResponse>(
      { error: "Only someone who can approve this stage can open it for review." },
      { status: 403 },
    );
  }
  return NextResponse.json<ReviewHoldReleaseResponse>(
    { error: "This review is no longer waiting. Refresh the session." },
    { status: 409 },
  );
}
