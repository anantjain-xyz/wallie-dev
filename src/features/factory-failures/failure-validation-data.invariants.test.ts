import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { FailureCohortMember } from "@/lib/factory-failures/cohort-contracts";
import type { Database } from "@/lib/supabase/database.types";

import type { loadFailureGroupScope } from "./failure-group-scope";
import { loadFailureValidation } from "./failure-validation-data";

type ObjectRead = Awaited<
  ReturnType<typeof import("@/lib/storage/private-object").readVerifiedPrivateObject>
>;
const readObject = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock("@/lib/storage/private-object", () => ({ readVerifiedPrivateObject: readObject }));

type Scope = NonNullable<Awaited<ReturnType<typeof loadFailureGroupScope>>>;

const id = (slot: number) => `63500000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const sha = "a".repeat(40);
const member: FailureCohortMember = {
  id: id(1),
  run_id: id(2),
  session_id: id(3),
  run_attempt_count: 1,
  session_title: null,
  session_number: 1,
  stage_name: "build",
  observed_at: "2026-01-02T10:00:00Z",
  configuration: {
    definition_revision_id: null,
    execution_revision_id: null,
    agent_id: id(4),
    agent_prompt_revision_id: id(5),
    model_provider: "provider",
    model_name: "model",
  },
  source: {
    kind: "validation",
    validation_run_id: id(2),
    validation_record_key: "check",
    target_commit_sha: sha,
    target_tree_sha: sha,
    evidence_state: "available",
  },
};
const log = {
  id: id(6),
  run_id: id(2),
  evidence_key: "check/log",
  kind: "log",
  storage_path: `${id(7)}/${id(2)}/${id(6)}`,
  sha256: "b".repeat(64),
  content_type: "text/plain",
  size_bytes: 4,
};
const record = {
  key: "check",
  command: "pnpm test",
  provenance: "harness",
  status: "failed",
  exitCode: 1,
  startedAt: "",
  completedAt: "",
  commitSha: sha,
  treeSha: sha,
  finalCommitSha: sha,
  finalTreeSha: sha,
  reportKeys: [],
  missingRequiredReports: [],
};

/** PostgREST for one failed check whose log reads as withheld from the given lookup on. */
function scopeFor(withholding: string | null, fromLookup: number): Scope {
  let lookups = 0;
  const rows = (table: string): unknown[] => {
    if (table === "sessions") return [{ id: id(3) }];
    if (table === "session_validation_evidence") return [{ records: [record] }];
    if (table === "session_validation_assets") return [log];
    if (table !== "session_validation_asset_withholdings") throw new Error(`Unexpected ${table}`);
    return withholding && ++lookups >= fromLookup ? [{ state: withholding }] : [];
  };
  const supabase = createClient<Database>("https://db.test", "key", {
    auth: { persistSession: false },
    global: {
      fetch: async (url) => Response.json(rows(new URL(String(url)).pathname.split("/").at(-1)!)),
    },
  });
  return {
    supabase,
    workspaceId: id(7),
    factoryId: id(8),
    currentMember: { kind: "human", is_active: true },
  } as unknown as Scope;
}

describe("loadFailureValidation", () => {
  // Fix: 1c52a740 (#928)
  it("reports an expired log as expired, a redacted one as withheld, and any other as neither", async () => {
    const bytes = fc.uint8Array({ maxLength: 8 }).map((value) => new Uint8Array(value));
    const available = bytes.map((value): ObjectRead => ({ status: "available", bytes: value }));
    const failed = (...statuses: Exclude<ObjectRead["status"], "available">[]) =>
      fc.constantFrom(...statuses).map((status): ObjectRead => ({ status }));
    const object = fc.oneof(
      available,
      failed("missing", "inaccessible", "integrity_mismatch", "unavailable"),
    );
    const raced = fc.oneof(available, failed("missing", "inaccessible"));
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("expired", "redacted", null),
        fc.oneof(
          fc.record({ fromLookup: fc.constant(1), read: object }),
          // The log can also be withheld while its bytes are read.
          fc.record({ fromLookup: fc.constant(2), read: raced }),
        ),
        async (withholding, { fromLookup, read }) => {
          readObject.mockResolvedValue(read);
          const result = await loadFailureValidation(scopeFor(withholding, fromLookup), member);
          const expected = withholding
            ? { expired: "expired", redacted: "withheld" }[withholding]
            : "available";
          expect(result.state).toBe(expected);
          if (expected === "available")
            expect(result.evidence?.logUnavailable).toBe(read.status !== "available");
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 1c52a740 (#928)
  it.each(["kept", "expired", "redacted"])(
    "reports evidence the viewer may not open as not viewable, never as withheld: with a log that is %s",
    async (log) => {
      const scope = scopeFor(log === "kept" ? null : log, 1);
      readObject.mockResolvedValue({ status: "available", bytes: new Uint8Array() });
      const states = { withheld: "not_viewable", unavailable: "unavailable" } as const;
      for (const evidence_state of ["withheld", "unavailable"] as const) {
        const source = { ...member.source, evidence_state };
        const result = await loadFailureValidation(scope, { ...member, source });
        expect(result).toEqual({ state: states[evidence_state], evidence: null });
      }
    },
  );
});
