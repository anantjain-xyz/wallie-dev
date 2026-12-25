import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

import { loadSessionPrReadinessDetails } from "./pr-readiness";

type Row = Record<string, unknown>;

const id = (group: number, index = 0) =>
  `${group}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const head = "b".repeat(40);
const tree = "c".repeat(40);
const other = "d".repeat(40);
const attempt = {
  attempt_count: 2,
  job_id: "job-1",
  repository_id: "repo-1",
  run_id: id(2),
  session_id: "session-1",
  workspace_id: id(1),
};
const own = { session_id: "session-1", workspace_id: id(1) };

/** A PostgREST query over in-memory rows: filters, order, limit and exact count. */
function query(rows: Row[]) {
  let matches = rows;
  let max = Infinity;
  let single = false;
  const sorts: string[] = [];
  const keep = (test: (row: Row) => boolean) => ((matches = matches.filter(test)), builder);
  const builder = {
    abortSignal: () => builder,
    eq: (column: string, value: unknown) => keep((row) => row[column] === value),
    in: (column: string, values: unknown[]) => keep((row) => values.includes(row[column])),
    limit: (count: number) => ((max = count), builder),
    maybeSingle: () => ((single = true), builder),
    order: (column: string) => (sorts.push(column), builder),
    select: () => builder,
    then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
      const sorted = matches.toSorted((left, right) => {
        const column = sorts.find((name) => left[name] !== right[name]);
        return column ? (String(left[column]) < String(right[column]) ? -1 : 1) : 0;
      });
      const data = single ? (sorted[0] ?? null) : sorted.slice(0, max);
      return Promise.resolve({ count: matches.length, data, error: null }).then(resolve, reject);
    },
  };
  return builder;
}

type Download = Uint8Array<ArrayBuffer> | { status: number };

/** The readiness the review page shows for one session whose pull request is otherwise ready. */
async function readiness(
  overrides: Record<string, Row[]>,
  options: {
    objects?: Map<string, Download>;
    requiredEvidence?: string[];
    /** The table whose read fails, once `readsBefore` reads of it have succeeded. */
    unreadable?: { table: string; readsBefore: number };
  } = {},
) {
  const tables: Record<string, Row[]> = {
    delivery_policies: [{ ...own, current_revision_id: "policy-1", pipeline_id: "pipe-1" }],
    delivery_policy_revisions: [
      {
        ...own,
        id: "policy-1",
        pipeline_id: "pipe-1",
        requirements: {
          deliveryMode: "code",
          freshnessSeconds: 3600,
          minimumApprovals: 0,
          requireArtifactApprovalForDelivery: true,
          requireCodeOwnerReview: false,
          requireResolvedThreads: true,
          requiredChecks: [],
          requiredEvidence: options.requiredEvidence ?? [],
          version: 1,
        },
      },
    ],
    github_installations: [{ id: "installation-1", suspended: false }],
    github_repositories: [
      {
        ...own,
        full_name: "acme/app",
        github_installation_id: "installation-1",
        html_url: "https://github.com/acme/app",
        id: "repo-1",
        is_archived: false,
        repo_id: 1,
      },
    ],
    session_git_checkpoints: [{ ...attempt, output_sha: head }],
    session_git_heads: [{ ...own, checkpoint_run_id: attempt.run_id }],
    session_pr_epochs: [{ id: "epoch-1", pr_number: 5, pr_url: null, repository_id: "repo-1" }],
    session_pr_refresh_queue: [{ ...own, last_observation_id: "observation-1", status: "current" }],
    session_pr_sync: [{ ...own, current_epoch_id: "epoch-1", status: "synced" }],
    session_pr_verification_observations: [observation({})],
    sessions: [
      {
        ...own,
        artifact_review_revision: 3,
        current_artifact_id: "artifact-1",
        current_stage_id: "stage-1",
        execute_pinned_definition: false,
        id: "session-1",
        pipeline_id: "pipe-1",
      },
    ],
    ...overrides,
  };
  let reads = 0;
  const admin = {
    from: (table: string) => {
      const builder = query(tables[table] ?? []);
      if (table === options.unreadable?.table && reads++ >= options.unreadable.readsBefore)
        builder.then = (resolve, reject) =>
          Promise.resolve({ count: null, data: null, error: { message: "timeout" } }).then(
            resolve,
            reject,
          );
      return builder;
    },
    storage: {
      from: () => ({
        download: (path: string) => ({
          asStream: async () => {
            const stored = options.objects?.get(path) ?? { status: 404 };
            if (!(stored instanceof Uint8Array)) return { data: null, error: stored };
            return { data: new Blob([stored]).stream(), error: null };
          },
        }),
      }),
    },
  } as unknown as SupabaseClient<Database>;
  const details = await loadSessionPrReadinessDetails(admin, "session-1");
  if (!details) throw new Error("The session has a delivery policy.");
  return details;
}

function observation(payload: { allChecks?: unknown; draft?: boolean }): Row {
  return {
    ...attempt,
    artifact_review_revision: 3,
    base_sha: "0".repeat(40),
    checkpoint_run_id: attempt.run_id,
    head_sha: head,
    id: "observation-1",
    observed_at: new Date().toISOString(),
    payload: {
      allChecks: payload.allChecks,
      blockers: [],
      checks: "passed",
      githubAccess: "available",
      mergeability: "passed",
      pr: {
        baseSha: "0".repeat(40),
        draft: payload.draft ?? false,
        headSha: head,
        number: 5,
        state: "open",
        updatedAt: "2026-12-10T10:00:00Z",
      },
      protection: "verified",
      reviews: "passed",
      threads: "passed",
      version: 1,
    },
    policy_revision_id: "policy-1",
    pr_epoch_id: "epoch-1",
    pr_number: 5,
    repository_full_name: "acme/app",
    source: "github",
  };
}

describe("the blocking request the review page can open", () => {
  // Fix: 524638b3 (#599)
  it("is the oldest open blocking thread of the session, with its own artifact, version and stage", async () => {
    const thread = fc.record({
      artifact_id: fc.constantFrom("artifact-1", "artifact-2", "artifact-3"),
      artifact_version: fc.integer({ min: 1, max: 9 }),
      created_at: fc.constantFrom("2026-12-01", "2026-12-02", "2026-12-03"),
      id: fc.nat({ max: 999 }).map((index) => id(5, index)),
      kind: fc.constantFrom("blocking", "blocking", "discussion"),
      session_id: fc.constantFrom("session-1", "session-1", "session-2"),
      stage_slug: fc.constantFrom("plan", "build"),
      status: fc.constantFrom("open", "open", "resolved", "dismissed"),
      workspace_id: fc.constant(id(1)),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(thread, { maxLength: 8, selector: (row) => row.id }),
        async (threads) => {
          const details = await readiness({ artifact_review_threads: threads });
          const open = threads.filter(
            (row) =>
              row.kind === "blocking" && row.status === "open" && row.session_id === "session-1",
          );
          const age = (row: (typeof open)[number]) => `${row.created_at} ${row.id}`;
          const oldest = open.find((row) => open.every((peer) => age(row) <= age(peer)));
          expect(details.artifactBlockingCount).toBe(open.length);
          expect(details.artifactBlockingTarget).toEqual(
            oldest
              ? {
                  artifactId: oldest.artifact_id,
                  artifactVersion: oldest.artifact_version,
                  stageSlug: oldest.stage_slug,
                  threadId: oldest.id,
                }
              : null,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("whether the current stage is the final one", () => {
  it("is read from the selected stages' order, and an unreadable session, selection or pipeline is an error, never a mid-pipeline stage", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.nat({ max: 3 }),
        // Its policy and its review are read from the session before its stage is.
        fc.constantFrom(
          undefined,
          { table: "sessions", readsBefore: 2 },
          { table: "session_selected_stages", readsBefore: 0 },
          { table: "pipeline_stages", readsBefore: 0 },
        ),
        async (count, at, unreadable) => {
          const stages = Array.from({ length: count }, (_, index) => `stage-${index}`);
          const current = at % count;
          const details = readiness(
            {
              pipeline_stages: stages.map((stage, position) => ({
                id: stage,
                pipeline_id: "pipe-1",
                position,
              })),
              session_selected_stages: stages.map((stage_id) => ({ ...own, stage_id })),
              sessions: [
                {
                  ...own,
                  artifact_review_revision: 3,
                  current_artifact_id: "artifact-1",
                  current_stage_id: stages[current],
                  execute_pinned_definition: false,
                  id: "session-1",
                  pipeline_id: "pipe-1",
                },
              ],
            },
            { unreadable },
          );
          if (unreadable) await expect(details).rejects.toThrow("stage");
          else expect((await details).finalStage).toBe(current === count - 1);
        },
      ),
    );
  });
});

describe("required validation evidence with a frozen plan", () => {
  const reportDefect = fc.constantFrom(
    "altered byte",
    "truncated",
    "longer",
    "missing",
    "forbidden",
    "storage outage",
    "expired",
    "receipt names another digest",
  );
  const commandReports = (defect: fc.Arbitrary<string | null>) =>
    fc.array(
      fc.array(fc.record({ bytes: fc.uint8Array({ minLength: 1, maxLength: 24 }), defect }), {
        minLength: 1,
        maxLength: 2,
      }),
      { minLength: 1, maxLength: 2 },
    );
  /** One column of the evidence receipt or its plan that belongs to other work. */
  const mismatch = fc.constantFrom(
    { evidence: { job_id: "job-2" } },
    { evidence: { attempt_count: 1 } },
    { evidence: { repository_id: "repo-2" } },
    { evidence: { commit_sha: other } },
    // The whole receipt, its command records included, describes another commit.
    { evidence: { commit_sha: other }, recordCommit: other },
    { evidence: { validation_tree_sha: other } },
    { plan: { job_id: "job-2" } },
    { plan: { attempt_count: 1 } },
    { plan: { repository_id: "repo-2" } },
    { plan: { commit_sha: other } },
    { plan: { validation_tree_sha: other } },
  );

  // Fix: 452ddf5a (#644)
  it("passes exactly when every stored report matches its recorded size and digest and the receipt and plan belong to the accepted run and commit and to one tree", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Half the cases have one kind of fault alone, so nothing else can hide it.
        fc.oneof(
          fc.tuple(commandReports(fc.constant(null)), fc.option(mismatch, { freq: 6, nil: null })),
          fc.tuple(
            commandReports(fc.option(reportDefect, { freq: 3, nil: null })),
            fc.option(mismatch, { freq: 2, nil: null }),
          ),
        ),
        async ([commands, wrong]) => {
          const objects = new Map<string, Download>();
          const assets: Row[] = [];
          const receipts: Row[] = [];
          const withholdings: Row[] = [];
          const recordCommit = wrong && "recordCommit" in wrong ? wrong.recordCommit : head;
          const records = commands.map((reports, command) => ({
            command: `run ${command}`,
            commitSha: recordCommit,
            completedAt: "2026-12-10T10:01:00Z",
            exitCode: 0,
            finalCommitSha: recordCommit,
            finalTreeSha: tree,
            key: `command-${command}`,
            missingRequiredReports: [],
            provenance: "harness",
            reportKeys: reports.map((_, index) => `command-${command}/report-${index}`),
            startedAt: "2026-12-10T10:00:00Z",
            status: "passed",
            treeSha: tree,
          }));
          for (const [command, reports] of commands.entries())
            for (const [index, { bytes, defect }] of reports.entries()) {
              const assetId = id(3, command * 10 + index);
              const path = `${id(1)}/${attempt.run_id}/${assetId}`;
              const row = {
                ...own,
                content_type: "text/plain",
                evidence_key: `command-${command}/report-${index}`,
                id: assetId,
                kind: "report",
                required: true,
                run_id: attempt.run_id,
                sha256: sha256(bytes),
                size_bytes: bytes.length,
                storage_path: path,
              };
              assets.push(row);
              receipts.push({
                contentType: row.content_type,
                id: row.id,
                key: row.evidence_key,
                kind: row.kind,
                required: true,
                sha256:
                  defect === "receipt names another digest" ? sha256(Buffer.from("x")) : row.sha256,
                sizeBytes: row.size_bytes,
                storagePath: path,
              });
              if (defect === "expired") withholdings.push({ asset_id: assetId, state: "expired" });
              const stored: Record<string, Download> = {
                "altered byte": bytes.map((byte, at) => (at === 0 ? byte ^ 1 : byte)),
                forbidden: { status: 403 },
                longer: Uint8Array.from([...bytes, 0]),
                missing: { status: 404 },
                "storage outage": { status: 503 },
                truncated: bytes.slice(1),
              };
              objects.set(path, stored[defect ?? ""] ?? Uint8Array.from(bytes));
            }
          const source = { ...attempt, commit_sha: head, validation_tree_sha: tree };
          const details = await readiness(
            {
              session_validation_asset_withholdings: withholdings,
              session_validation_assets: assets,
              session_validation_evidence: [
                {
                  ...source,
                  assets: receipts,
                  records,
                  ...(wrong && "evidence" in wrong ? wrong.evidence : {}),
                },
              ],
              session_validation_plans: [
                {
                  ...source,
                  plan: { commands: [], version: 1 },
                  ...(wrong && "plan" in wrong ? wrong.plan : {}),
                },
              ],
            },
            { objects, requiredEvidence: records.map(({ key }) => key) },
          );
          const passed = commands.map(
            (reports) => !wrong && reports.every(({ defect }) => defect === null),
          );
          expect(details.evidence?.required.map(({ status }) => status === "passed")).toEqual(
            passed,
          );
          expect(details.evaluation.dimensions.evidence === "passed").toBe(!passed.includes(false));
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("the note on a review that opened early", () => {
  const checks = ["CI", "E2E", "Deploy preview"];
  const kinds = { check_run: "check", status: "status", workflow_run: "workflow" } as const;
  type Kind = keyof typeof kinds;
  /** Every item one evaluation of this pull request can report. */
  const reportable = [
    ...(["check_run", "status", "workflow_run"] as Kind[]).flatMap((kind) =>
      (["pending", "failed"] as const).flatMap((outcome) =>
        checks.map((name) => ({
          code: `github_${kinds[kind]}_${outcome}`,
          kind,
          outcome,
          requirement: name,
        })),
      ),
    ),
    { code: "github_pr_draft" },
  ];
  /** Reasons other writers record on the hold; no evaluation repeats them. */
  const recordedElsewhere = [
    "github_automated_review_thread_unaddressed",
    "github_automated_review_settling",
    "github_automated_review_threads_unverified",
    "github_review_threads_unobserved",
    "review_ready_evaluation_failed",
    "delivery_policy_missing",
    "automatic_repair_limit_reached",
    "automatic_repair_budget_exhausted",
    "a_code_from_a_later_release",
  ].map((code) => ({ code }));

  // Fix: 81823bcc (#1118)
  it("marks a recorded check or draft blocker resolved exactly when the current head was observed without it and under 64 items are open", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray([...reportable, ...recordedElsewhere]),
        fc.subarray(reportable),
        fc.constantFrom(0, 0, 0, 0, 60, 80),
        fc.constantFrom("this head", "this head", "this head", "another head", "never"),
        fc.constantFrom("released", "released", "released", "held"),
        async (recorded, open, otherFailures, observed, status) => {
          const listed = (outcome: "failed" | "pending") =>
            open.flatMap((item) =>
              "kind" in item && item.outcome === outcome
                ? [{ kind: item.kind, name: item.requirement }]
                : [],
            );
          const failed = [
            ...listed("failed"),
            ...Array.from({ length: otherFailures }, (_, index) => ({
              kind: "check_run",
              name: `Shard ${index}`,
            })),
          ];
          const pending = listed("pending");
          const allChecks = {
            failed,
            outcome: failed.length ? "blocked" : pending.length ? "checking" : "passed",
            pending,
            sha: observed === "this head" ? head : other,
            total: 100,
            truncated: false,
            version: 1,
          };
          const { reviewHold } = await readiness({
            session_pr_sync: [
              {
                ...own,
                current_epoch_id: "epoch-1",
                review_hold_artifact_id: "artifact-1",
                review_hold_blockers: recorded.map((item) => ({
                  class: "wait",
                  code: item.code,
                  ...("requirement" in item ? { requirement: item.requirement } : {}),
                })),
                review_hold_deadline_at: "2026-12-10T09:30:00Z",
                review_hold_outcome: status === "released" ? "timed_out" : null,
                review_hold_released_at: status === "released" ? "2026-12-10T09:30:00Z" : null,
                review_hold_started_at: "2026-12-10T09:00:00Z",
                status: "synced",
              },
            ],
            session_pr_verification_observations: [
              observation({
                allChecks: observed === "never" ? undefined : allChecks,
                draft: open.some(({ code }) => code === "github_pr_draft"),
              }),
            ],
          });
          const current =
            status === "released" && observed === "this head" && open.length + otherFailures < 64;
          const everReported: Array<{ code: string }> = reportable;
          expect(reviewHold?.blockers.map(({ resolved }) => resolved)).toEqual(
            recorded.map(
              (item) => current && everReported.includes(item) && !open.some((now) => now === item),
            ),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
