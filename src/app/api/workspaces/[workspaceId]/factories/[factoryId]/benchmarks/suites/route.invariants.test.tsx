// @vitest-environment jsdom
import { createClient } from "@supabase/supabase-js";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SuiteCurationForm } from "@/features/factory-benchmarks/suite-curation-form";
import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

import { POST } from "./route";

const id = (part: number) => `d74670cb-0000-4000-8000-${String(part).padStart(12, "0")}`;
const [workspaceId, factoryId] = [id(1), id(2)];
type Task = { revisionId: string; tags: string[] };
type CurateArgs = Database["public"]["Functions"]["curate_factory_benchmark_suite"]["Args"];

const tagsOf = fc.subarray(["api", "slow", "ui"]);
// Each task as the page loaded it (or not yet there), and the tags it was given since, if any.
const tasks = fc
  .array(
    fc.record({
      loaded: fc.option(tagsOf, { freq: 5 }),
      edited: fc.option(tagsOf, { freq: 2 }),
    }),
    { minLength: 1, maxLength: 5 },
  )
  .map((cases) =>
    cases.map(({ loaded, edited }, index) => {
      const shown = loaded && { revisionId: id(100 + index), tags: loaded };
      return { shown, current: edited ? { revisionId: id(200 + index), tags: edited } : shown };
    }),
  );

const matching = (all: (Task | null)[], tag: string) =>
  all.flatMap((task) => (task?.tags.includes(tag) ? [task.revisionId] : [])).sort();

// The database, which checks a preview only if it is sent one (see supabase/tests/benchmark_invariants.sql).
function database(current: (Task | null)[], save: (members: string[]) => void) {
  const refuse = (code: string) => Response.json({ code, message: "refused" }, { status: 400 });
  return createClient<Database>("https://suites.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const name = new URL(String(input)).pathname.replace("/rest/v1/", "");
        if (name === "factories") return Response.json([{ id: factoryId }]);
        if (name !== "rpc/curate_factory_benchmark_suite") throw new Error(`Unexpected ${name}`);
        const args = JSON.parse(String(init?.body)) as CurateArgs;
        const members = matching(current, args.p_selection_tags?.join() ?? "");
        const preview = args.p_preview_task_revision_ids;
        if (preview && [...preview].sort().join() !== members.join()) return refuse("PT412");
        if (members.length === 0 && !args.p_allow_empty) return refuse("PT428");
        save(members);
        return Response.json({ id: id(3), suite_id: id(4), revision_number: 1 });
      },
    },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("benchmark suite form and route", () => {
  // Fix: d74670cb (#825)
  it("save a suite by tags with exactly the tasks the form shows, or not at all if the matches changed", async () => {
    await fc.assert(
      fc.asyncProperty(tasks, fc.constantFrom("api", "slow", "ui"), async (cases, tag) => {
        let saved: string[] | null = null;
        const client = database(
          cases.map(({ current }) => current),
          (members) => (saved = members),
        );
        mocked.createSupabaseAdminClient.mockReturnValue(client);
        mocked.requireWorkspaceAccessById.mockResolvedValue({
          ok: true,
          context: { supabase: client, user: { id: id(5) } },
        });
        vi.stubGlobal("fetch", async (path: string, init: RequestInit) =>
          POST(new Request(`http://localhost${path}`, init), {
            params: Promise.resolve({ workspaceId, factoryId }),
          }),
        );
        const taskChoices = cases.flatMap(({ shown }, index) =>
          shown
            ? [
                {
                  id: shown.revisionId,
                  task_id: id(300 + index),
                  name: `Task ${index}`,
                  revision_number: 1,
                  tags: shown.tags,
                  replay_eligibility: "eligible",
                  acceptance_criteria: "Keep the criteria.",
                  eligibility_reason: null,
                  source: null,
                },
              ]
            : [],
        );
        const wanted = matching(
          cases.map(({ shown }) => shown),
          tag,
        );
        const now = matching(
          cases.map(({ current }) => current),
          tag,
        );
        try {
          render(
            <SuiteCurationForm {...{ workspaceId, factoryId, taskChoices }} workspaceSlug="acme" />,
          );
          fireEvent.change(screen.getByRole("textbox", { name: "Suite name" }), {
            target: { value: "Suite" },
          });
          fireEvent.click(screen.getByRole("radio", { name: "Match tags" }));
          fireEvent.change(screen.getByRole("textbox", { name: "Selection tags" }), {
            target: { value: tag },
          });
          if (wanted.length === 0) fireEvent.click(screen.getByLabelText(/^Save without tasks/));
          fireEvent.click(screen.getByRole("button", { name: /^Save (empty )?suite$/ }));
          await waitFor(() => expect(saved ?? screen.queryByRole("alert")).toBeTruthy());
          expect(saved).toEqual(wanted.join() === now.join() ? wanted : null);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 20 },
    );
  });
});
