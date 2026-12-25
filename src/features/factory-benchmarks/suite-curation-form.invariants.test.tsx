// @vitest-environment jsdom
import { createClient } from "@supabase/supabase-js";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/workspaces/[workspaceId]/factories/[factoryId]/benchmarks/suites/route";
import type { Database } from "@/lib/supabase/database.types";

import { fixtureId as id } from "./benchmark-comparison.fixtures";
import { SuiteCurationForm } from "./suite-curation-form";

const mocked = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.client }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async () => ({
    ok: true,
    context: { supabase: mocked.client(), user: { id: id(5) } },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const [workspaceId, factoryId, suiteId, revisionId] = [id(1), id(2), id(3), id(4)];
type CurateArgs = Database["public"]["Functions"]["curate_factory_benchmark_suite"]["Args"];
type Suite = { name: string; purpose: string; tags: string[] | null; members: string[] };

const tag = fc.constantFrom("api", "slow", "ui");
const purpose = fc.constantFrom("regression", "holdout");
const savedSuite = fc.record({
  tags: fc.option(fc.uniqueArray(tag, { minLength: 1 }), { freq: 4 }),
  purpose,
  // Each task of the factory: in the suite or not, its tags now, and whether it was revised since.
  tasks: fc.array(
    fc.record({ member: fc.boolean(), revised: fc.boolean(), tags: fc.uniqueArray(tag) }),
    { maxLength: 4 },
  ),
});
const edit = fc
  .record({ rename: fc.boolean(), purpose })
  .filter(({ rename, purpose: next }) => rename || next === "holdout");

/** The database: it keeps a selection only when asked to, and otherwise stores the one it is sent. */
function database(
  suite: Suite,
  latest: { id: string; tags: string[] }[],
  save: (s: Suite) => void,
) {
  return createClient<Database>("https://suites.invalid", "fixture-key", {
    auth: {
      storageKey: crypto.randomUUID(),
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: async (input, init) => {
        const name = new URL(String(input)).pathname.replace("/rest/v1/", "");
        if (name === "factories") return Response.json([{ id: factoryId }]);
        if (name !== "rpc/curate_factory_benchmark_suite") throw new Error(`Unexpected ${name}`);
        const args = JSON.parse(String(init?.body)) as CurateArgs;
        const tags = args.p_selection_tags ?? null;
        const selection = args.p_preserve_selection
          ? { tags: suite.tags, members: suite.members }
          : {
              tags,
              members: tags
                ? latest.filter((task) => tags.every((t) => task.tags.includes(t))).map((t) => t.id)
                : (args.p_task_revision_ids ?? []),
            };
        save({ name: args.p_name, purpose: args.p_purpose, ...selection });
        return Response.json({ id: id(6), suite_id: suiteId, revision_number: 2 });
      },
    },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("benchmark suite form", () => {
  // Fix: d74670cb (#825)
  it("keeps the tag rule and the exact task revisions of a suite when only its name or purpose is edited", async () => {
    await fc.assert(
      fc.asyncProperty(savedSuite, edit, async ({ tags, purpose: was, tasks }, change) => {
        const task = (index: number, revision: number) => ({
          id: id(100 * revision + index),
          task_id: id(900 + index),
          name: `Task ${index}`,
          revision_number: revision,
          tags: tasks[index].tags,
          replay_eligibility: "eligible",
          acceptance_criteria: "Keep the criteria.",
          eligibility_reason: null,
          source: null,
        });
        const members = tasks.flatMap(({ member }, index) => (member ? [task(index, 1)] : []));
        const latest = tasks.map(({ revised }, index) => task(index, revised ? 2 : 1));
        const suite = { name: "Nightly", purpose: was, tags, members: members.map((m) => m.id) };
        const wanted = {
          ...suite,
          name: change.rename ? "Weekly" : suite.name,
          purpose: change.purpose,
        };
        const saved: Suite[] = [];
        mocked.client.mockReturnValue(database(suite, latest, (next) => saved.push(next)));
        vi.stubGlobal("fetch", async (path: string, init: RequestInit) =>
          POST(new Request(`http://localhost${path}`, init), {
            params: Promise.resolve({ workspaceId, factoryId }),
          }),
        );
        render(
          <SuiteCurationForm
            {...{ workspaceId, factoryId }}
            workspaceSlug="acme"
            taskChoices={latest}
            draft={{
              suiteId,
              revisionId,
              name: "Nightly",
              purpose: was,
              selectionTags: tags,
              members,
            }}
          />,
        );
        try {
          if (change.rename) {
            fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
              target: { value: "Weekly" },
            });
          }
          if (change.purpose !== was) {
            fireEvent.click(screen.getByRole("combobox", { name: "Suite purpose" }));
            fireEvent.click(
              screen.getByRole("option", {
                name: change.purpose === "holdout" ? "Holdout" : "Regression",
              }),
            );
          }
          const empty = screen.queryByLabelText(/^Save without tasks/);
          if (empty) fireEvent.click(empty);
          fireEvent.click(screen.getByRole("button", { name: /^Save (empty )?suite$/ }));
          await waitFor(() => expect(saved.length + screen.queryAllByRole("alert").length).toBe(1));
          const [{ members: kept, ...rest }] = saved;
          expect({ ...rest, members: [...kept].sort() }).toEqual({
            ...wanted,
            members: [...wanted.members].sort(),
          });
        } finally {
          cleanup();
        }
      }),
      { endOnFailure: true, numRuns: 25 },
    );
  });
});
