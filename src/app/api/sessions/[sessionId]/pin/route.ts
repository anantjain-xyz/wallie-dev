import { NextResponse } from "next/server";
import { z } from "zod";

import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ sessionId: string }> };

const noStore = { "Cache-Control": "private, no-store" };
const sessionIdSchema = z.string().uuid();
const answerSchema = z.object({
  pinnedAt: z.string().min(1).nullable(),
  sessionId: z.string().uuid(),
});

function failure(error: string, status: number, code?: string) {
  return NextResponse.json(code ? { code, error } : { error }, { headers: noStore, status });
}

/**
 * Pins (PUT) or unpins (DELETE) a session in the caller's sidebar. Pins are
 * personal: `set_session_pin` writes only the caller's own pin, through the
 * RLS client, and answers P0002 for a session they cannot open and PT409
 * (409 pin_limit) for a new pin past the member's 50 live pins.
 */
async function setPin({ params }: Params, pinned: boolean) {
  const sessionId = sessionIdSchema.safeParse((await params).sessionId);
  if (!sessionId.success) return failure("Session not found.", 404);

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure("Unauthorized", 401);

  const { data: session, error: sessionError } = await supabase
    .from("sessions")
    .select("id, workspace_id")
    .eq("id", sessionId.data)
    .maybeSingle();
  if (sessionError) return failure("Could not read the session.", 500);
  if (!session) return failure("Session not found.", 404);

  const gated = await enforceRateLimit("phaseAction", `${session.workspace_id}:${user.id}`);
  if (gated.response) return gated.response;

  const { data, error } = await supabase.rpc("set_session_pin", {
    p_pinned: pinned,
    p_session_id: session.id,
  });
  if (error) {
    if (error.code === "P0002") return failure("Session not found.", 404);
    if (pinned && error.code === "PT409") {
      return failure("You can pin up to 50 sessions. Unpin one first.", 409, "pin_limit");
    }
    return failure(pinned ? "Could not pin the session." : "Could not unpin the session.", 500);
  }
  const answer = answerSchema.safeParse(data);
  if (!answer.success || answer.data.sessionId !== session.id) {
    return failure("The pin answer was invalid.", 500);
  }
  return NextResponse.json(answer.data, { headers: noStore });
}

export async function PUT(_request: Request, params: Params) {
  return setPin(params, true);
}

export async function DELETE(_request: Request, params: Params) {
  return setPin(params, false);
}
