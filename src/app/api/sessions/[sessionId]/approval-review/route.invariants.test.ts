import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ loadReviewContext: vi.fn() }));

vi.mock("@/features/sessions/review/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/sessions/review/http")>()),
  loadReviewContext: mocked.loadReviewContext,
}));
vi.mock("@/lib/pipeline/pr-readiness", () => ({ evaluateSessionPrReadiness: async () => null }));

import { GET } from "./route";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

type Thread = {
  artifact_id: string;
  artifact_version: number;
  created_at: string;
  id: string;
  kind: string;
  session_id: string;
  stage_slug: string;
  status: string;
  workspace_id: string;
};

/** PostgREST semantics for one table read: filters, ordering, limit, exact count and head. */
function threadTable(rows: Thread[]) {
  let found = [...rows];
  let head = false;
  let max = Infinity;
  const orders: Array<keyof Thread> = [];
  const query = {
    eq(column: keyof Thread, value: unknown) {
      found = found.filter((row) => row[column] === value);
      return query;
    },
    limit(count: number) {
      max = count;
      return query;
    },
    order(column: keyof Thread, { ascending = true } = {}) {
      expect(ascending).toBe(true);
      orders.push(column);
      return query;
    },
    select(_columns: string, options?: { head?: boolean }) {
      head = options?.head ?? false;
      return query;
    },
    then<T>(resolve: (result: unknown) => T) {
      const sorted = [...found].sort((left, right) => {
        const column = orders.find((name) => left[name] !== right[name]);
        return column ? (left[column] < right[column] ? -1 : 1) : 0;
      });
      const data = head ? null : sorted.slice(0, max);
      return Promise.resolve({ count: found.length, data, error: null }).then(resolve);
    },
  };
  return query;
}

const thread = fc.record<Thread>({
  artifact_id: fc.uuid(),
  artifact_version: fc.integer({ max: 9, min: 1 }),
  // Few distinct times, so many threads are tied.
  created_at: fc.integer({ max: 4, min: 1 }).map((day) => `2026-12-0${day}T00:00:00Z`),
  id: fc.uuid(),
  kind: fc.constantFrom("blocking", "blocking", "blocking", "comment"),
  session_id: fc.constantFrom(SESSION_ID, SESSION_ID, SESSION_ID, "another-session"),
  stage_slug: fc.constantFrom("plan", "build", "test"),
  status: fc.constantFrom("open", "open", "open", "resolved", "superseded"),
  workspace_id: fc.constantFrom("ws-1", "ws-1", "ws-1", "ws-2"),
});

describe("GET /api/sessions/[sessionId]/approval-review", () => {
  // Fix: bd0903ad (#822)
  it("names the oldest open blocking thread by its own id, artifact, version and stage, or null when none is open", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(thread, { maxLength: 12, selector: ({ id }) => id }),
        async (threads) => {
          mocked.loadReviewContext.mockResolvedValue({
            session: { artifact_review_revision: 4, id: SESSION_ID, workspace_id: "ws-1" },
            supabase: { from: () => threadTable(threads) },
          });
          const response = await GET(
            new Request(
              `http://localhost/api/sessions/${SESSION_ID}/approval-review?include=blockingTarget`,
            ),
            { params: Promise.resolve({ sessionId: SESSION_ID }) },
          );
          const blockers = threads.filter(
            (row) =>
              row.kind === "blocking" &&
              row.status === "open" &&
              row.session_id === SESSION_ID &&
              row.workspace_id === "ws-1",
          );
          const oldest = blockers.reduce<Thread | null>((first, row) => {
            if (!first) return row;
            const key = ({ created_at, id }: Thread) => `${created_at} ${id}`;
            return key(row) < key(first) ? row : first;
          }, null);
          expect(await response.json()).toEqual({
            blockingCount: blockers.length,
            blockingTarget: oldest && {
              artifactId: oldest.artifact_id,
              artifactVersion: oldest.artifact_version,
              stageSlug: oldest.stage_slug,
              threadId: oldest.id,
            },
            reviewRevision: 4,
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});
