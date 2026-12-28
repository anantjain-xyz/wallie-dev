import { z } from "zod";

import { privateError, privateJson } from "@/lib/http/private-json";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  answerSessionSpecification,
  findSpecificationSession,
  readSessionSpecification,
} from "@/lib/sessions/specification";
import { answerSpecificationSchema } from "@/lib/sessions/specification-contracts";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { wakeWorkerAfterResponse } from "@/lib/worker/wake-after-response";

type Context = { params: Promise<{ sessionId: string }> };

const sessionIdSchema = z.string().uuid();

async function loadContext(context: Context) {
  const parsed = sessionIdSchema.safeParse((await context.params).sessionId);
  if (!parsed.success)
    return { ok: false, response: privateError("Session not found.", 404) } as const;
  const reader = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(reader);
  if (!user) return { ok: false, response: privateError("Unauthorized.", 401) } as const;

  const session = await findSpecificationSession(reader, parsed.data);
  return session
    ? ({ ok: true, reader, user, session } as const)
    : ({ ok: false, response: privateError("Specification not found.", 404) } as const);
}

export async function GET(_request: Request, context: Context) {
  try {
    const access = await loadContext(context);
    return access.ok
      ? privateJson(await readSessionSpecification(access.reader, access.session))
      : access.response;
  } catch {
    return privateError("Could not load the specification.", 500);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const access = await loadContext(context);
    if (!access.ok) return access.response;
    const { reader, session, user } = access;

    const parsed = answerSpecificationSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return privateError(parsed.error.issues[0]?.message ?? "Invalid answer.", 400);
    }

    const [gated, member] = await Promise.all([
      enforceRateLimit("phaseAction", `${session.workspace_id}:${user.id}`),
      reader
        .from("workspace_members")
        .select("id")
        .eq("workspace_id", session.workspace_id)
        .eq("user_id", user.id)
        .eq("kind", "human")
        .eq("is_active", true)
        .maybeSingle(),
    ]);
    if (gated.response) return gated.response;
    if (member.error) throw member.error;
    if (!member.data) return privateError("Active workspace membership is required.", 403);

    const receipt = await answerSessionSpecification({
      admin: createSupabaseAdminClient(),
      session,
      actorMemberId: member.data.id,
      answer: parsed.data,
      wake: wakeWorkerAfterResponse,
    });
    return privateJson(receipt);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (code === "42501") return privateError("You do not have access to answer.", 403);
    if (code === "P0002" || code === "PT404") return privateError("Clarification not found.", 404);
    if (code === "P0005")
      return privateError("This request was already used for a different answer.", 409);
    if (["P0003", "40001", "55000", "PT409", "PT412"].includes(code)) {
      return privateError("The specification changed. Refresh before answering.", 409);
    }
    if (code === "22023" || code === "22001") return privateError("Invalid answer.", 400);
    return privateError("Could not submit the answer. Please retry.", 500);
  }
}
