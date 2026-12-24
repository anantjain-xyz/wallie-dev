import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { SessionReviewSession } from "@/features/sessions/detail/data";
import {
  mergeArtifactRealtimeRow,
  mergeCompletionRealtimeRow,
  mergeSessionRealtimeRow,
} from "@/features/sessions/detail/realtime";
import { applySessionMutationPatch } from "@/features/sessions/optimistic";
import type { SessionPhaseCompletion } from "@/features/sessions/types";

const stages = ["plan", "build", "verify", "ship"].map((slug, position) => ({
  description: "",
  id: `stage-${position}`,
  name: slug,
  position,
  slug,
}));

/** A Postgres timestamp `micros` after a fixed second; Postgres drops trailing zeros. */
function timestamp(micros: number) {
  const second = String(Math.floor(micros / 1_000_000)).padStart(2, "0");
  const fraction = String(micros % 1_000_000)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return `2026-05-21T13:00:${second}${fraction ? `.${fraction}` : ""}+00:00`;
}

const baseSession: SessionReviewSession = {
  archivedAt: null,
  artifacts: [],
  attachments: [],
  createdAt: timestamp(0),
  currentArtifactVersion: null,
  currentStageId: "stage-0",
  currentStageSlug: "plan",
  id: "session-1",
  linearIssueId: null,
  linearIssueUrl: null,
  number: 7,
  phaseCompletions: [],
  phaseStatus: "in_progress",
  pipeline: { stages },
  promptMd: "Prompt",
  pullRequests: [],
  rejectionCount: 0,
  title: "Before any event",
  updatedAt: timestamp(0),
};

/** Distinct update times, in order, most of them within one millisecond of each other. */
const updateTimes = fc
  .uniqueArray(
    fc.oneof(
      { arbitrary: fc.integer({ max: 999, min: 1 }), weight: 3 },
      { arbitrary: fc.integer({ max: 59_999_999, min: 1 }), weight: 1 },
    ),
    { maxLength: 6, minLength: 2 },
  )
  .map((micros) => micros.sort((left, right) => left - right).map(timestamp));

/** Every version, delivered in any order, with some delivered twice. */
function deliveries<Row>(versions: Row[]) {
  const all = { maxLength: versions.length, minLength: versions.length };
  return fc
    .tuple(
      fc.shuffledSubarray(versions, all),
      fc.shuffledSubarray(versions),
      fc.constantFrom("any", "newest-first" as const),
    )
    .map(([order, echoes, shape]) =>
      shape === "any" ? [...order, ...echoes] : [...versions].reverse(),
    );
}

describe("session realtime rows", () => {
  const sessionRows = updateTimes.chain((times) =>
    fc
      .tuple(
        ...times.map((updated_at, index) =>
          fc.record({
            archived_at: fc.constantFrom(null, timestamp(5)),
            created_at: fc.constant(baseSession.createdAt),
            current_artifact_id: fc.constantFrom(null, "artifact-1", "artifact-2"),
            current_artifact_version: fc.nat({ max: 5 }),
            current_stage_id: fc.constantFrom(...stages.map(({ id }) => id)),
            id: fc.constant(baseSession.id),
            linear_issue_id: fc.constantFrom(null, "WAL-1"),
            linear_issue_url: fc.constant(null),
            number: fc.constant(baseSession.number),
            phase_status: fc.constantFrom(
              "approved" as const,
              "awaiting_review" as const,
              "in_progress" as const,
              "rejected" as const,
            ),
            prompt_md: fc.constantFrom("Prompt", "Edited prompt"),
            rejection_count: fc.nat({ max: 3 }),
            title: fc.constant(`Title ${index}`),
            updated_at: fc.constant(updated_at),
          }),
        ),
      )
      .chain((versions) =>
        fc.record({ delivered: deliveries(versions), newest: fc.constant(versions.at(-1)!) }),
      ),
  );

  // Fix: f84e3cb5 (#245)
  it("leave the session at the version with the greatest updated_at, to the microsecond, in every delivery order", () => {
    fc.assert(
      fc.property(sessionRows, ({ delivered, newest }) => {
        const merged = delivered.reduce<SessionReviewSession>(mergeSessionRealtimeRow, baseSession);
        expect(merged).toEqual({
          ...baseSession,
          archivedAt: newest.archived_at,
          currentArtifactId: newest.current_artifact_id,
          currentArtifactVersion: newest.current_artifact_version,
          currentStageId: newest.current_stage_id,
          currentStageSlug: stages.find(({ id }) => id === newest.current_stage_id)?.slug,
          linearIssueId: newest.linear_issue_id,
          phaseStatus: newest.phase_status,
          promptMd: newest.prompt_md,
          rejectionCount: newest.rejection_count,
          title: newest.title,
          updatedAt: newest.updated_at,
        });
      }),
      { numRuns: 200 },
    );
  });

  // Fix: f84e3cb5 (#245)
  it("leave an artifact at its row with the greatest created_at in every delivery order", () => {
    const rows = updateTimes.chain((times) => {
      const versions = times.map((created_at, index) => ({
        artifact_json: `# Body ${index}`,
        created_at,
        id: "artifact-1",
        session_id: baseSession.id,
        stage_slug: "plan",
        version: 1,
      }));
      return fc.record({ delivered: deliveries(versions), newest: fc.constant(versions.at(-1)!) });
    });
    fc.assert(
      fc.property(rows, ({ delivered, newest }) => {
        const merged = delivered.reduce(mergeArtifactRealtimeRow, baseSession);
        expect(merged.artifacts.map(({ createdAt, payload }) => [createdAt, payload])).toEqual([
          [newest.created_at, newest.artifact_json],
        ]);
      }),
      { numRuns: 100 },
    );
  });

  // Fix: f84e3cb5 (#245)
  it("leave a stage's completion at its row with the greatest completed_at in every delivery order", () => {
    const rows = updateTimes.chain((times) => {
      const versions = times.map((completed_at, index) => ({
        completed_at,
        id: `completion-${index}`,
        session_id: baseSession.id,
        stage_id: "stage-0",
        stage_slug: "plan",
      }));
      return fc.record({ delivered: deliveries(versions), newest: fc.constant(versions.at(-1)!) });
    });
    fc.assert(
      fc.property(rows, ({ delivered, newest }) => {
        const merged = delivered.reduce(mergeCompletionRealtimeRow, baseSession);
        expect(merged.phaseCompletions.map(({ completedAt, id }) => [completedAt, id])).toEqual([
          [newest.completed_at, newest.id],
        ]);
      }),
      { numRuns: 100 },
    );
  });
});

describe("stage completions after a slug rename", () => {
  /** New slugs for every stage: fresh names, or names another stage used before. */
  const renames = fc
    .shuffledSubarray([...stages.map(({ slug }) => slug), "design", "release", "docs"], {
      maxLength: stages.length,
      minLength: stages.length,
    })
    // The first two stages always trade names, so every run reuses one stage's slug for another.
    .map(([, , ...rest]) => ["build", "plan", ...rest.map((slug, index) => `${slug}-${index}`)]);
  const history = fc.record({
    completedBefore: fc.subarray([0, 1, 2, 3], { minLength: 1 }),
    completedAfter: fc.array(fc.nat({ max: 3 }), { maxLength: 4, minLength: 1 }),
    slugs: renames,
  });
  const completion = (stage: number, slug: string, order: number): SessionPhaseCompletion => ({
    completedAt: timestamp(order * 1000),
    id: `completion-${stage}`,
    stageId: `stage-${stage}`,
    stageSlug: slug,
  });
  const recorded = (session: SessionReviewSession) =>
    session.phaseCompletions.map(({ completedAt, stageId }) => `${stageId} ${completedAt}`).sort();
  /** Every completed stage once, at its latest completion, whatever the stage is called. */
  function expected(before: number[], after: number[]) {
    const latest = new Map(before.map((stage) => [stage, 1]));
    after.forEach((stage, index) => latest.set(stage, index + 2));
    return [...latest].map(([stage, order]) => `stage-${stage} ${timestamp(order * 1000)}`).sort();
  }
  const before = (completed: number[]): SessionReviewSession => ({
    ...baseSession,
    phaseCompletions: completed.map((stage) => completion(stage, stages[stage]!.slug, 1)),
  });

  // Fix: c4126609 (#411)
  it("stay recorded once per stage when realtime rows arrive under the new slugs", () => {
    fc.assert(
      fc.property(history, ({ completedAfter, completedBefore, slugs }) => {
        const merged = completedAfter.reduce((session, stage, index) => {
          const next = completion(stage, slugs[stage]!, index + 2);
          return mergeCompletionRealtimeRow(session, {
            completed_at: next.completedAt,
            // Approving a stage again after a rejection writes a new row.
            id: `completion-${stage}-${index}`,
            session_id: session.id,
            stage_id: next.stageId!,
            stage_slug: next.stageSlug,
          });
        }, before(completedBefore));
        expect(recorded(merged)).toEqual(expected(completedBefore, completedAfter));
      }),
      { numRuns: 200 },
    );
  });

  // Fix: c4126609 (#411)
  it("stay recorded once per stage when approvals made here use the new slugs", () => {
    fc.assert(
      fc.property(history, ({ completedAfter, completedBefore, slugs }) => {
        const merged = completedAfter.reduce(
          (session, stage, index) =>
            applySessionMutationPatch(session, {
              phaseCompletion: completion(stage, slugs[stage]!, index + 2),
            }),
          before(completedBefore),
        );
        expect(recorded(merged)).toEqual(expected(completedBefore, completedAfter));
      }),
      { numRuns: 200 },
    );
  });

  // Fix: c4126609 (#411)
  it("are matched by slug only while the stage id is missing from either record", () => {
    fc.assert(
      fc.property(fc.nat({ max: 3 }), fc.nat({ max: 3 }), fc.boolean(), (old, next, missingOld) => {
        const withoutId = ({ completedAt, stageSlug }: SessionPhaseCompletion) => ({
          completedAt,
          stageSlug,
        });
        const first = completion(old, stages[old]!.slug, 1);
        const second = completion(next, stages[next]!.slug, 2);
        const merged = applySessionMutationPatch(
          { ...baseSession, phaseCompletions: [missingOld ? withoutId(first) : first] },
          { phaseCompletion: missingOld ? second : withoutId(second) },
        );
        expect(merged.phaseCompletions.map(({ stageSlug }) => stageSlug)).toEqual(
          old === next ? [second.stageSlug] : [first.stageSlug, second.stageSlug],
        );
      }),
    );
  });
});
