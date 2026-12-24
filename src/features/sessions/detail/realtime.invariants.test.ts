import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { SessionReviewSession } from "@/features/sessions/detail/data";
import {
  mergeArtifactRealtimeRow,
  reconcileSessionRecoverySnapshot,
} from "@/features/sessions/detail/realtime";

const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 0, minute)).toISOString();
const session: SessionReviewSession = {
  archivedAt: null,
  artifacts: [],
  attachments: [],
  createdAt: at(0),
  currentArtifactId: null,
  currentArtifactVersion: null,
  currentStageId: "stage",
  currentStageSlug: "plan",
  id: "session",
  linearIssueId: null,
  linearIssueUrl: null,
  number: 1,
  phaseCompletions: [],
  phaseStatus: "in_progress",
  pipeline: { stages: [] },
  promptMd: "",
  pullRequests: [],
  title: "Session",
  updatedAt: at(0),
};

/** Values by row id, written into every child list of a session and read back from it. */
type Rows = Map<string, number>;
const rowsOf = (cells: { id: string; value: number | null }[]): Rows =>
  new Map(cells.flatMap(({ id, value }) => (value === null ? [] : [[id, value]])));

const lists = {
  artifacts: {
    read: (from: SessionReviewSession): Rows =>
      new Map(from.artifacts.map(({ id, payload }) => [id ?? "", Number(payload)])),
    write: (rows: Rows) => ({
      // Every artifact shares one stage and version, so only its id tells it apart.
      artifacts: [...rows].map(([id, payload]) => ({
        createdAt: at(0),
        id,
        payload,
        stageSlug: "plan",
        version: 1,
      })),
    }),
  },
  attachments: {
    read: (from: SessionReviewSession): Rows =>
      new Map(from.attachments.map(({ id, sizeBytes }) => [id, sizeBytes])),
    write: (rows: Rows) => ({
      attachments: [...rows].map(([id, sizeBytes]) => ({
        contentType: "image/png",
        fileName: id,
        id,
        position: 0,
        sizeBytes,
      })),
    }),
  },
  phaseCompletions: {
    read: (from: SessionReviewSession): Rows =>
      new Map(
        from.phaseCompletions.map(({ completedAt, id }) => [
          id ?? "",
          new Date(completedAt).getUTCMinutes(),
        ]),
      ),
    write: (rows: Rows) => ({
      phaseCompletions: [...rows].map(([id, minute]) => ({
        completedAt: at(minute),
        id,
        stageId: `stage-${id}`,
        stageSlug: `stage-${id}`,
      })),
    }),
  },
  pullRequests: {
    read: (from: SessionReviewSession): Rows =>
      new Map(from.pullRequests.map(({ id, pullRequestNumber }) => [id, pullRequestNumber ?? 0])),
    write: (rows: Rows) => ({
      pullRequests: [...rows].map(([id, pullRequestNumber]) => ({
        id,
        pullRequestNumber,
        pullRequestUrl: null,
      })),
    }),
  },
};
type List = keyof typeof lists;

describe("session realtime state", () => {
  // Fix: 1c2f58ad (#421)
  it("keeps every row that changed after a refresh began, takes every other row from the refreshed snapshot, and takes the session's own fields from the newer of the two", () => {
    const value = fc.option(fc.integer({ max: 4, min: 1 }));
    const row = fc.record({
      before: value,
      // "seen" is a realtime event; "unseen" is a local change with no event of its own.
      change: fc.constantFrom("none", "seen", "unseen"),
      live: value,
      server: value,
    });
    fc.assert(
      fc.property(
        fc.constantFrom<List>("artifacts", "attachments", "phaseCompletions", "pullRequests"),
        fc.array(row, { maxLength: 6 }),
        row,
        fc.integer({ max: 3, min: 0 }),
        fc.integer({ max: 3, min: 0 }),
        (list, generated, last, liveMinute, serverMinute) => {
          const rows = [
            ...generated,
            last,
            // The shape of the bug, always present: a row that arrived after the snapshot was read.
            { before: null, change: "seen", live: 1, server: null },
          ].map((cell, index) => ({
            ...cell,
            // Only artifacts, completions and pull requests have realtime events.
            change: list === "attachments" && cell.change === "seen" ? "unseen" : cell.change,
            id: `row-${index}`,
          }));
          const isLive = (cell: (typeof rows)[number]) =>
            cell.change === "seen" || (cell.change === "unseen" && cell.live !== cell.before);
          const build = (rowValues: Rows, title: string, minute: number) => ({
            ...session,
            ...lists[list].write(rowValues),
            title,
            updatedAt: at(minute),
          });
          const pick = (choose: (cell: (typeof rows)[number]) => number | null) =>
            rowsOf(rows.map((cell) => ({ id: cell.id, value: choose(cell) })));

          const merged = reconcileSessionRecoverySnapshot(
            build(
              pick((cell) => cell.before),
              "before",
              0,
            ),
            build(
              pick((cell) => (cell.change === "none" ? cell.before : cell.live)),
              "live",
              liveMinute,
            ),
            build(
              pick((cell) => cell.server),
              "server",
              serverMinute,
            ),
            { [list]: new Set(rows.filter((cell) => cell.change === "seen").map(({ id }) => id)) },
          );

          expect(lists[list].read(merged)).toEqual(
            pick((cell) => (isLive(cell) ? cell.live : cell.server)),
          );
          if (liveMinute !== serverMinute)
            expect(merged.title).toBe(liveMinute > serverMinute ? "live" : "server");
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: 61a49908 (#544)
  it("keeps every artifact that arrives under its own id, whichever stages and versions they share, and only a newer copy of the same id replaces it", () => {
    const arrival = fc.record({
      id: fc.constantFrom("a", "b", "c", "d"),
      minute: fc.integer({ max: 5, min: 0 }),
      stage_slug: fc.constantFrom("plan", "build"),
      version: fc.constantFrom(1, 2),
    });
    fc.assert(
      fc.property(fc.array(arrival, { maxLength: 10 }), arrival, (generated, first) => {
        // The shape of the bug, always present: a second artifact with the same stage and version.
        const twin = { ...first, id: "twin" };
        const arrivals = [first, ...generated, twin];
        const newest = new Map<string, number>();
        let current = session;
        for (const [index, { minute, ...row }] of arrivals.entries()) {
          current = mergeArtifactRealtimeRow(current, {
            ...row,
            artifact_json: index,
            created_at: at(minute),
            session_id: session.id,
          });
          const kept = newest.get(row.id);
          if (kept === undefined || minute > arrivals[kept]!.minute) newest.set(row.id, index);
        }
        const shown = current.artifacts.map(({ id, payload }) => [id, payload]);
        expect(shown).toHaveLength(newest.size);
        expect(new Map(shown as [string, number][])).toEqual(newest);
      }),
      { numRuns: 200 },
    );
  });
});
