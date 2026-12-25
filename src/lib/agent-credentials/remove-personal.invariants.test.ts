import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ createSupabaseAdminClient: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "member" }) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));

import { DELETE as removeClaudeCode } from "@/app/api/claude-code/connection/route";
import { DELETE as removeCodex } from "@/app/api/codex/connection/route";
import { DELETE as removeCursor } from "@/app/api/cursor/connection/route";
import { DELETE as removeOpenCode } from "@/app/api/opencode/connection/route";
import { DELETE as removeOpenCodeProvider } from "@/app/api/opencode/providers/[providerId]/route";

type Row = Record<string, string | number>;

/** One credential table: a delete removes the rows that every filter matches, in one step. */
let rows: Row[] = [];
function credentialTable() {
  const filters: [string, unknown][] = [];
  const run = () => {
    const removed = rows.filter((row) => filters.every(([key, value]) => row[key] === value));
    rows = rows.filter((row) => !removed.includes(row));
    return { data: removed[0] ?? null, error: null };
  };
  const query = {
    eq(key: string, value: unknown) {
      filters.push([key, value]);
      return query;
    },
    select: () => query,
    maybeSingle: async () => run(),
    then: (resolve: (result: ReturnType<typeof run>) => unknown) => resolve(run()),
  };
  return { delete: () => query };
}

const providerId = "acme";
const removals: [string, boolean, (request: Request) => Promise<Response>][] = [
  ["Claude Code", false, removeClaudeCode],
  ["Codex", true, removeCodex],
  ["Cursor", false, removeCursor],
  ["OpenCode", false, removeOpenCode],
  [
    "OpenCode provider",
    false,
    (request) => removeOpenCodeProvider(request, { params: Promise.resolve({ providerId }) }),
  ],
];

const tab = fc.integer({ min: 0, max: 2 });
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("save" as const) }) },
  // Codex refreshes its token in place: the generation stays and the version grows.
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("refresh" as const) }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("open" as const), tab }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("remove" as const), tab }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("remove unconfirmed" as const),
      header: fc.constantFrom(null, "*", '""', "W/x", "11111111-1111-4111-8111-111111111111"),
    }),
  },
);

beforeEach(() => {
  mocked.createSupabaseAdminClient.mockReturnValue({ from: credentialTable });
});

describe("removing a personal credential", () => {
  // Fix: 5cb4f7de (#927)
  it.each(removals)(
    "deletes the stored %s credential only when it is the exact one the person confirmed",
    async (_name, versioned, remove) => {
      let saves = 0;
      const send = (header: string | null) =>
        remove(
          new Request("http://localhost/api/connection", {
            headers: header === null ? {} : { "If-Match": header },
            method: "DELETE",
          }),
        );
      const stored = () =>
        rows.find((row) => row.user_id === "member" && row.provider_id !== "other");
      const tag = (row: Row) =>
        `"${row.credential_generation}${versioned ? `.${row.credential_version}` : ""}"`;
      const save = () => {
        rows = rows.filter((row) => row !== stored());
        saves += 1;
        rows.push({
          user_id: "member",
          provider_id: providerId,
          credential_generation: `11111111-1111-4111-8111-${String(saves).padStart(12, "0")}`,
          credential_version: 1,
        });
      };

      await fc.assert(
        fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 14 }), async (steps) => {
          const untouched: Row[] = [
            {
              user_id: "colleague",
              provider_id: providerId,
              credential_generation: "g",
              credential_version: 1,
            },
          ];
          if (remove === removals[4]![2]) {
            untouched.push({ ...untouched[0], user_id: "member", provider_id: "other" });
          }
          rows = [...untouched];
          const confirmed = new Map<number, string>();
          save();
          for (const action of steps) {
            const before = stored();
            if (action.kind === "save") save();
            else if (action.kind === "refresh") {
              if (versioned && before)
                before.credential_version = Number(before.credential_version) + 1;
            } else if (action.kind === "open") {
              if (before) confirmed.set(action.tab, tag(before));
            } else {
              const header =
                action.kind === "remove" ? (confirmed.get(action.tab) ?? null) : action.header;
              const matches = before !== undefined && header === tag(before);
              const response = await send(header);
              expect(stored(), `${header} against ${before && tag(before)}`).toBe(
                matches ? undefined : before,
              );
              expect(response.status === 204).toBe(matches);
            }
            expect(rows).toEqual(expect.arrayContaining(untouched));
          }
        }),
        {
          examples: [
            [[{ kind: "open", tab: 0 }, { kind: "save" }, { kind: "remove", tab: 0 }]],
            [[{ kind: "open", tab: 0 }, { kind: "refresh" }, { kind: "remove", tab: 0 }]],
          ],
          numRuns: 150,
        },
      );
    },
  );
});
