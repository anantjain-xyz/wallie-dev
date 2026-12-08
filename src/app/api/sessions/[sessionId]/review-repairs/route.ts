import { NextResponse } from "next/server";
import { z } from "zod";

import {
  reviewRepairSchema,
  type ReviewRepair,
  type ReviewRepairsResponse,
} from "@/features/sessions/detail/review-repairs-contracts";
import { CI_REPAIR_LIMIT_PER_STAGE } from "@/lib/pipeline/job-feedback";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ sessionId: string }> };

const REPAIR_COLUMNS =
  "id, reason, outcome, skip_reason, head_sha, pr_number, artifact_version, repair_number, repair_attempts_used, repair_attempts_limit, failed_checks, run_id, created_at, finished_at";

const storedFailedChecks = z.array(
  z
    .object({
      kind: z.enum(["check_run", "status", "workflow_run"]),
      name: z.string(),
      conclusion: z.string().nullish(),
    })
    .strip(),
);

/** Recent automatic repairs for one session, read through RLS (session access only). */
export async function GET(_request: Request, { params }: Params) {
  const { sessionId } = await params;
  if (!z.string().uuid().safeParse(sessionId).success) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: session, error: sessionError } = await supabase
    .from("sessions")
    .select("id")
    .eq("id", sessionId)
    .maybeSingle();
  if (sessionError) {
    return NextResponse.json({ error: "Could not read the session." }, { status: 500 });
  }
  if (!session) return NextResponse.json({ error: "Session not found" }, { status: 404 });

  const { data, error } = await supabase
    .from("session_review_repairs")
    .select(REPAIR_COLUMNS)
    .eq("session_id", sessionId)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) {
    return NextResponse.json({ error: "Could not load automatic repairs." }, { status: 500 });
  }

  const repairs: ReviewRepair[] = [];
  for (const row of data ?? []) {
    const checks = storedFailedChecks.safeParse(row.failed_checks);
    const parsed = reviewRepairSchema.safeParse({
      id: row.id,
      reason: row.reason,
      outcome: row.outcome,
      skipReason: row.skip_reason,
      headSha: row.head_sha,
      prNumber: row.pr_number,
      artifactVersion: row.artifact_version,
      repairNumber: row.repair_number,
      repairLimit: CI_REPAIR_LIMIT_PER_STAGE,
      attemptsUsed: row.repair_attempts_used,
      attemptsLimit: row.repair_attempts_limit,
      failedChecks: checks.success
        ? checks.data.slice(0, 100).map((check) => ({
            kind: check.kind,
            name: check.name.slice(0, 200) || "unnamed check",
            conclusion: check.conclusion?.slice(0, 100) ?? null,
          }))
        : [],
      runId: row.run_id,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    });
    // A record this version cannot present is left out, never guessed at.
    if (parsed.success) repairs.push(parsed.data);
  }
  return NextResponse.json<ReviewRepairsResponse>({ repairs });
}
