import { NextResponse } from "next/server";
import { z } from "zod";

import {
  reviewRepairSchema,
  type ReviewRepair,
  type ReviewRepairsResponse,
  type ReviewRepairThread,
} from "@/features/sessions/detail/review-repairs-contracts";
import { CI_REPAIR_LIMIT_PER_STAGE } from "@/lib/pipeline/job-feedback";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ sessionId: string }> };

const REPAIR_COLUMNS =
  "id, reason, outcome, skip_reason, head_sha, pr_number, artifact_version, repair_number, repair_attempts_used, repair_attempts_limit, failed_checks, review_threads, run_id, created_at, finished_at";
// Never the write-back lease token, which members cannot read.
const DISPOSITION_COLUMNS =
  "repair_id, thread_key, path, line, disposition, reason, write_back_status, write_back_error";

const storedThreads = z.array(z.object({ key: z.string() }).passthrough());
const dispositionRow = z.object({
  repair_id: z.string(),
  thread_key: z.string(),
  path: z.string().nullable(),
  line: z.number().nullable(),
  disposition: z.enum(["fixed", "declined"]).nullable(),
  reason: z.string().nullable(),
  write_back_status: z.enum(["pending", "done", "failed", "skipped"]).nullable(),
  write_back_error: z.string().nullable(),
});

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

  // Per-thread results for repairs that received automated-review threads.
  const withThreads = (data ?? []).filter(
    (row) => storedThreads.safeParse(row.review_threads).data?.length,
  );
  const threadsByRepair = new Map<string, ReviewRepairThread[]>();
  if (withThreads.length) {
    const { data: rows, error: threadsError } = await supabase
      .from("session_review_thread_dispositions")
      .select(DISPOSITION_COLUMNS)
      .eq("session_id", sessionId)
      .in(
        "repair_id",
        withThreads.map((row) => row.id),
      )
      .order("thread_key", { ascending: true })
      .limit(200);
    if (threadsError) {
      return NextResponse.json({ error: "Could not load automatic repairs." }, { status: 500 });
    }
    for (const raw of rows ?? []) {
      const parsed = dispositionRow.safeParse(raw);
      if (!parsed.success) continue;
      const thread = parsed.data;
      const list = threadsByRepair.get(thread.repair_id) ?? [];
      list.push({
        path: thread.path ? thread.path.slice(0, 300) : null,
        line: thread.line && thread.line > 0 ? thread.line : null,
        disposition: thread.disposition,
        reason: thread.disposition === "declined" ? (thread.reason?.slice(0, 500) ?? null) : null,
        writeBack: thread.write_back_status,
        writeBackError:
          thread.write_back_error && /^[a-z][a-z0-9_]{0,63}$/.test(thread.write_back_error)
            ? thread.write_back_error
            : null,
      });
      threadsByRepair.set(thread.repair_id, list);
    }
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
      reviewThreads: (threadsByRepair.get(row.id) ?? []).slice(0, 20),
      runId: row.run_id,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    });
    // A record this version cannot present is left out, never guessed at.
    if (parsed.success) repairs.push(parsed.data);
  }
  return NextResponse.json<ReviewRepairsResponse>({ repairs });
}
