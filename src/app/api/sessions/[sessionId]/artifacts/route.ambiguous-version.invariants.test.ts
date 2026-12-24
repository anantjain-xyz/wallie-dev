import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "./route";

const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const SESSION_ID = uuid(100);

type Row = Record<string, unknown>;

/** The parts of PostgREST this route uses; ties in an order keep the stored row order. */
function query(rows: Row[]) {
  let found = [...rows];
  const chain = {
    eq(column: string, value: unknown) {
      if (!column.includes(".")) found = found.filter((row) => row[column] === value);
      return chain;
    },
    limit: async (count: number) => ({ data: found.slice(0, count), error: null }),
    maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
    order(column: string) {
      found.sort((left, right) => Number(right[column]) - Number(left[column]));
      return chain;
    },
    select: () => chain,
  };
  return chain;
}

describe("GET /api/sessions/[sessionId]/artifacts", () => {
  // Fix: 61a49908 (#544)
  it("returns an artifact only when the request names exactly one: its own id, a version nothing else shares, or the latest of a stage whose current artifact is known", async () => {
    const history = fc.record({
      current: fc.option(fc.nat({ max: 5 }), { freq: 1 }),
      isCurrentStage: fc.boolean(),
      pick: fc.nat({ max: 5 }),
      versions: fc.array(fc.integer({ max: 3, min: 1 }), { maxLength: 6, minLength: 1 }),
    });
    await fc.assert(
      fc.asyncProperty(history, async ({ current, isCurrentStage, pick, versions }) => {
        // The shape of the bug, always present: the last artifact repeats an existing version.
        const stored = [...versions, versions[0]!].map((version, index) => ({
          artifact_json: { index },
          created_at: "2026-10-02T00:00:00.000Z",
          id: uuid(index),
          session_id: SESSION_ID,
          stage_id: "stage",
          stage_slug: "plan",
          version,
        }));
        const pointer = current === null ? undefined : stored[current % stored.length];
        const chosen = stored[pick % stored.length]!;
        const tables: Record<string, Row[]> = {
          session_artifacts: stored,
          session_selected_stages: [
            {
              session_id: SESSION_ID,
              stage: { id: "stage", pipeline_id: "pipeline", slug: "plan" },
              workspace_id: "workspace",
            },
          ],
          sessions: [
            {
              current_artifact_id: pointer?.id ?? null,
              current_artifact_version: (pointer ?? chosen).version,
              current_stage_id: isCurrentStage ? "stage" : "later stage",
              execute_pinned_definition: false,
              id: SESSION_ID,
              pipeline_id: "pipeline",
              workspace_id: "workspace",
            },
          ],
        };
        mocked.createSupabaseServerClient.mockResolvedValue({
          from: (table: string) => query(tables[table] ?? []),
        });
        const returned = async (selector: string) => {
          const response = await GET(
            new Request(
              `http://localhost/api/sessions/${SESSION_ID}/artifacts?stage=plan&${selector}`,
            ),
            { params: Promise.resolve({ sessionId: SESSION_ID }) },
          );
          const body = (await response.json()) as { artifact?: { id: string } };
          return body.artifact?.id ?? response.status;
        };
        const onlyOne = (version: number) => {
          const matches = stored.filter((row) => row.version === version);
          return matches.length === 1 ? matches[0]!.id : 409;
        };

        expect(await returned(`artifactId=${chosen.id}`)).toBe(chosen.id);
        for (const { version } of [chosen, stored[0]!])
          expect(await returned(`version=${version}`)).toBe(onlyOne(version));
        expect(await returned("latest=true")).toBe(
          isCurrentStage
            ? (pointer?.id ?? 409)
            : onlyOne(Math.max(...stored.map((row) => row.version))),
        );
      }),
      {
        // An unknown current artifact of the current stage, whose versions alone look unambiguous.
        examples: [[{ current: null, isCurrentStage: true, pick: 1, versions: [1, 2] }]],
        numRuns: 150,
      },
    );
  });
});
