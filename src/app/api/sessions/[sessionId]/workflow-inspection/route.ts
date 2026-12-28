import { z } from "zod";

import {
  loadWorkflowInspection,
  parseWorkflowInspectionCursor,
} from "@/lib/factory-workflows/inspection";
import { workflowInspectionUuidSchema } from "@/lib/factory-workflows/inspection-contracts";
import { privateError, privateJson } from "@/lib/http/private-json";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

const querySchema = z.object({
  runId: workflowInspectionUuidSchema.optional(),
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,640}$/)
    .optional(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const sessionId = workflowInspectionUuidSchema.safeParse((await params).sessionId);
  if (!sessionId.success) return privateError("Workflow not found.", 404);

  const search = new URL(request.url).searchParams;
  const query = querySchema.safeParse({
    runId: search.get("runId") ?? undefined,
    cursor: search.get("cursor") ?? undefined,
  });
  if (!query.success) return privateError("Invalid workflow inspection request.", 400);
  const { runId, cursor } = query.data;
  const before = cursor === undefined ? undefined : parseWorkflowInspectionCursor(cursor);
  if (
    cursor !== undefined &&
    (!before || before.sessionId !== sessionId.data || before.runId !== (runId ?? null))
  ) {
    return privateError("Invalid workflow history cursor.", 400);
  }

  try {
    const supabase = await createSupabaseServerClient();
    if (!(await getSupabaseUserOrNull(supabase))) return privateError("Unauthorized.", 401);

    const projection = await loadWorkflowInspection(supabase, {
      sessionId: sessionId.data,
      runId,
      before: before ?? undefined,
      signal: request.signal,
    });
    if (!projection) return privateError("Workflow not found.", 404);
    return privateJson(projection);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "22023") {
      return privateError("Invalid workflow history cursor.", 400);
    }
    return privateError("Workflow history is unavailable.", 503);
  }
}
