import { NextResponse } from "next/server";

import { loadSessionReviewCapabilities } from "@/features/sessions/detail/review-capabilities";
import type { SessionMutationErrorResponse } from "@/features/sessions/mutation-contracts";
import { logServerFailure } from "@/lib/http/server-failure";
import { isSessionId } from "@/lib/sessions/session-id";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ sessionId: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { sessionId } = await params;
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);

  if (!user) {
    return NextResponse.json<SessionMutationErrorResponse>(
      { code: "unauthorized", error: "Unauthorized" },
      { status: 401 },
    );
  }

  if (!isSessionId(sessionId)) {
    return NextResponse.json<SessionMutationErrorResponse>(
      { code: "not_found", error: "Session not found" },
      { status: 404 },
    );
  }

  const { data: session, error } = await supabase
    .from("sessions")
    .select("id, current_stage_id, workspace_id")
    .eq("id", sessionId)
    .maybeSingle();

  if (error) {
    logServerFailure("review-capabilities lookup", error);
    return NextResponse.json<SessionMutationErrorResponse>(
      { code: "mutation_failed", error: "Couldn’t load this session. Try again." },
      { status: 500 },
    );
  }
  if (!session) {
    return NextResponse.json<SessionMutationErrorResponse>(
      { code: "not_found", error: "Session not found" },
      { status: 404 },
    );
  }

  const capabilities = await loadSessionReviewCapabilities({
    memberUserId: user.id,
    sessionId: session.id,
    stageId: session.current_stage_id,
    supabase,
    workspaceId: session.workspace_id,
  });

  return NextResponse.json({ ...capabilities, stageId: session.current_stage_id });
}
