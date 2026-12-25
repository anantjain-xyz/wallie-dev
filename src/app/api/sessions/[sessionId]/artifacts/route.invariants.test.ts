import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ createSupabaseServerClient: vi.fn() }));

vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "./route";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const WORDS = ["plan", "build", "test", "ship", "design", "verify"];

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
const uuid = (kind: number, index: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** One table read with PostgREST semantics, including filters on an embedded row. */
function query(rows: Row[]) {
  let found = [...rows];
  const cell = (row: Row, path: string) =>
    path.split(".").reduce<unknown>((value, key) => (value as Row | null)?.[key], row);
  const chain = {
    eq(path: string, value: unknown) {
      found = found.filter((row) => cell(row, path) === value);
      return chain;
    },
    limit(count: number) {
      found = found.slice(0, count);
      return chain;
    },
    maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
    order(path: string, { ascending = true } = {}) {
      const rank = (row: Row) => cell(row, path) as number | string;
      const sign = ascending ? 1 : -1;
      found.sort((left, right) => (rank(left) < rank(right) ? -sign : sign));
      return chain;
    },
    select: () => chain,
    then: <T>(resolve: (result: unknown) => T) =>
      Promise.resolve({ data: found, error: null }).then(resolve),
  };
  return chain;
}

async function get(tables: Tables, search: Record<string, string>) {
  mocked.createSupabaseServerClient.mockResolvedValue({
    from: (table: string) => query(tables[table] ?? []),
  });
  const response = await GET(
    new Request(
      `http://localhost/api/sessions/${SESSION_ID}/artifacts?${new URLSearchParams(search)}`,
    ),
    { params: Promise.resolve({ sessionId: SESSION_ID }) },
  );
  return { body: (await response.json()) as Row, status: response.status };
}

/** A session whose stages are named `slugs` now. Every other row keeps the name it was stored with. */
function database(slugs: string[], rows: Omit<Tables, "sessions">, current: number): Tables {
  return {
    ...rows,
    session_selected_stages: slugs.map((slug, stage) => ({
      session_id: SESSION_ID,
      stage: { id: uuid(1, stage), pipeline_id: "pipeline", slug },
      workspace_id: "ws-1",
    })),
    sessions: [
      {
        current_artifact_id: uuid(2, current * 10 + 1),
        current_artifact_version: 1,
        current_stage_id: uuid(1, current),
        execute_pinned_definition: false,
        id: SESSION_ID,
        pipeline_id: "pipeline",
        workspace_id: "ws-1",
      },
    ],
  };
}

describe("GET /api/sessions/[sessionId]/artifacts", () => {
  // Fix: 61a49908 (#544)
  it("returns the same artifacts, bodies, authors and change requests for a stage after any renames and slug swaps", async () => {
    const history = fc.integer({ max: 3, min: 2 }).chain((count) =>
      fc.record({
        after: fc.shuffledSubarray(WORDS, { maxLength: count, minLength: count }),
        // Versions of each stage, and which of them were sent back.
        stages: fc.array(fc.array(fc.boolean(), { maxLength: 3, minLength: 1 }), {
          maxLength: count,
          minLength: count,
        }),
      }),
    );
    await fc.assert(
      fc.asyncProperty(history, async ({ after, stages }) => {
        const before = WORDS.slice(0, stages.length);
        fc.pre(before.some((slug, stage) => slug !== after[stage]));
        const versions = stages.flatMap((rejected, stage) =>
          rejected.map((sentBack, index) => ({
            minute: stage * 10 + index,
            row: {
              session_id: SESSION_ID,
              stage_id: uuid(1, stage),
              stage_slug: before[stage],
            },
            sentBack,
            stage,
            version: index + 1,
          })),
        );
        const stored = {
          agent_runs: versions.map(({ minute, row, version }) => ({
            ...row,
            finished_at: at(minute),
            model_name: `model ${row.stage_slug} ${version}`,
            model_provider: "codex",
            status: "success",
          })),
          session_artifact_feedback: versions
            .filter(({ sentBack }) => sentBack)
            .map(({ minute, row, version }) => ({
              ...row,
              created_at: at(minute),
              feedback_text: `Feedback ${row.stage_slug} ${version}`,
              target_version: version,
            })),
          session_artifacts: versions.map(({ minute, row, stage, version }) => ({
            ...row,
            artifact_json: `Text ${row.stage_slug} ${version}`,
            created_at: at(minute),
            id: uuid(2, stage * 10 + version),
            version,
          })),
        };
        for (const [stage, rejected] of stages.entries()) {
          const selectors: Array<Record<string, string>> = [
            {},
            { latest: "true" },
            { version: String(rejected.length) },
            { artifactId: uuid(2, stage * 10 + 1) },
          ];
          for (const selector of selectors) {
            const ask = async (slugs: string[]) => {
              // The version is asked for while another stage may be under review.
              const current = "version" in selector ? 0 : stage;
              const { body, status } = await get(database(slugs, stored, current), {
                stage: slugs[stage]!,
                ...selector,
              });
              const text = JSON.stringify(body).replaceAll(
                `"stageSlug":"${slugs[stage]}"`,
                '"stageSlug":"(current name)"',
              );
              return { answer: JSON.parse(text) as Row, status };
            };
            const original = await ask(before);
            const renamed = await ask(after);
            expect({ original, selector }).toMatchObject({ original: { status: 200 } });
            expect({ after, before, renamed }).toEqual({ after, before, renamed: original });
          }
          const list = await get(database(before, stored, stage), { stage: before[stage]! });
          expect(list.body.artifacts).toHaveLength(rejected.length);
        }
      }),
      { numRuns: 60 },
    );
  });

  // Fix: 598e6b58 (#1056)
  it("returns the newest written feedback on the highest rejected version of the stage, or null when none was written", async () => {
    const entry = fc.record({
      feedback_text: fc.constantFrom(null, "", " \n\t", "Shorten it.", " Keep the plan. ", "0"),
      session_id: fc.constantFrom(SESSION_ID, SESSION_ID, SESSION_ID, "another-session"),
      stage_id: fc.constantFrom(uuid(1, 0), uuid(1, 0), uuid(1, 0), uuid(1, 1)),
      target_version: fc.integer({ max: 4, min: 1 }),
    });
    const rows = fc
      .array(fc.tuple(entry, fc.nat(9999)), { maxLength: 10 })
      // Rows arrive in any order; no two were written in the same minute.
      .map((list) => list.map(([row, order], index) => ({ order: order * 10 + index, row })))
      .map((list) => list.map(({ order, row }) => ({ ...row, created_at: at(order) })));
    await fc.assert(
      fc.asyncProperty(rows, async (session_artifact_feedback) => {
        const { body } = await get(
          database(["plan", "build"], { session_artifact_feedback, session_artifacts: [] }, 0),
          { stage: "plan" },
        );
        let newest: (typeof session_artifact_feedback)[number] | null = null;
        for (const row of session_artifact_feedback) {
          if (row.session_id !== SESSION_ID || row.stage_id !== uuid(1, 0)) continue;
          if (!row.feedback_text || !/\S/.test(row.feedback_text)) continue;
          const newer =
            !newest ||
            row.target_version > newest.target_version ||
            (row.target_version === newest.target_version && row.created_at > newest.created_at);
          if (newer) newest = row;
        }
        expect({ latestFeedback: body.latestFeedback }).toEqual({
          latestFeedback: newest && {
            createdAt: newest.created_at,
            text: newest.feedback_text,
            version: newest.target_version,
          },
        });
      }),
      { numRuns: 200 },
    );
  });
});
