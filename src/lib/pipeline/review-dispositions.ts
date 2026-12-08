import "server-only";

import { z } from "zod";

import { sanitizeCiText } from "@/features/github/ci-failure-evidence";
import { readSandboxBoundedTextFile } from "@/lib/sandbox/bounded-text-file";
import type { SandboxHandle } from "@/lib/sandbox/types";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";

/**
 * The agent's per-thread report for an automated-review repair. It lives in
 * an attempt-specific file outside the checkout; the worker reads it on the
 * trusted side, validates it, and records it before the repaired version is
 * published. A missing or malformed report records nothing and never fails
 * the run: unreported threads stay unaddressed.
 */

export const REVIEW_DISPOSITIONS_MAX_BYTES = 32 * 1024;
export const REVIEW_DISPOSITION_REASON_MAX_CHARS = 500;

export function reviewDispositionsPath(runId: string) {
  if (!/^[a-zA-Z0-9-]+$/.test(runId)) throw new Error("Invalid review disposition run identity.");
  return `/tmp/wallie-review-dispositions-${runId}.json`;
}

export type ReviewThreadDisposition =
  | { key: string; disposition: "fixed" }
  | { key: string; disposition: "declined"; reason: string };

const entrySchema = z.object({
  key: z.string(),
  disposition: z.enum(["fixed", "declined"]),
  reason: z.string().optional(),
});

/**
 * Validated dispositions for the repair's own thread keys. Unknown keys and
 * invalid entries are dropped; the first entry per key wins; a declined
 * thread needs a non-empty reason, which is redacted, put on one line, and
 * bounded. Null when the report is not the expected JSON shape at all.
 */
export function parseReviewDispositions(
  text: string,
  keys: ReadonlySet<string>,
  secrets: readonly string[] = [],
): ReviewThreadDisposition[] | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const list =
    json && typeof json === "object" && !Array.isArray(json)
      ? (json as { threads?: unknown }).threads
      : json;
  if (!Array.isArray(list)) return null;
  const seen = new Set<string>();
  const result: ReviewThreadDisposition[] = [];
  for (const raw of list.slice(0, 100)) {
    const entry = entrySchema.safeParse(raw);
    if (!entry.success || !keys.has(entry.data.key) || seen.has(entry.data.key)) continue;
    if (entry.data.disposition === "fixed") {
      seen.add(entry.data.key);
      result.push({ key: entry.data.key, disposition: "fixed" });
      continue;
    }
    const reason = Array.from(
      sanitizeCiText(entry.data.reason ?? "", secrets)
        .replace(/\s+/g, " ")
        .trim(),
    )
      .slice(0, REVIEW_DISPOSITION_REASON_MAX_CHARS)
      .join("")
      .trim();
    if (!reason) continue;
    seen.add(entry.data.key);
    result.push({ key: entry.data.key, disposition: "declined", reason });
  }
  return result;
}

/**
 * Read, validate, and record the agent's report. Returns how many threads
 * were recorded. A missing, malformed, or empty report is still recorded, as
 * an empty one: this attempt reported on no thread, which withdraws anything
 * an earlier, discarded attempt of the same job recorded.
 */
export async function stageReviewDispositions(input: {
  admin: ReturnType<typeof createSupabaseAdminClient>;
  sandbox: SandboxHandle;
  repairId: string;
  runId: string;
  keys: readonly string[];
  secrets: readonly string[];
  signal?: AbortSignal;
}): Promise<number> {
  const text = await readSandboxBoundedTextFile({
    sandbox: input.sandbox,
    path: reviewDispositionsPath(input.runId),
    maxBytes: REVIEW_DISPOSITIONS_MAX_BYTES,
    signal: input.signal,
  });
  const dispositions =
    text === null ? [] : (parseReviewDispositions(text, new Set(input.keys), input.secrets) ?? []);
  const record = input.admin.rpc("record_session_review_repair_dispositions", {
    p_repair_id: input.repairId,
    p_run_id: input.runId,
    p_dispositions: dispositions as unknown as Json,
  });
  const result = await (input.signal ? record.abortSignal(input.signal) : record);
  input.signal?.throwIfAborted();
  if (result.error) throw new Error("Review thread dispositions could not be recorded.");
  return result.data ?? 0;
}
