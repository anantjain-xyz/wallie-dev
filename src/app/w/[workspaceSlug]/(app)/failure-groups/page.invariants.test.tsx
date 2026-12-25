import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";

import FailureGroupsPage from "./page";

const factory: FactorySelectionOption = {
  id: "7c000000-0000-4000-8000-000000000001",
  isDefault: true,
  name: "Paper",
  status: "active",
};
const knownRevision = "7c000000-0000-4000-8000-00000000000a";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadActiveWorkspaceFactoryOptions: async () => [factory],
  loadWorkspaceFactoryOptions: async () => [factory],
}));
vi.mock("@/features/factories/factory-selector", () => ({ FactorySelector: () => null }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    supabase: {},
    user: { id: "viewer" },
    workspace: { id: "workspace", slug: "paper" },
  }),
}));
vi.mock("@/features/factory-failures/failure-group-proposals", () => ({
  loadPendingProposals: async () => new Map(),
}));
vi.mock("@/lib/factory-failures/cohorts", () => ({
  listFailureCohorts: async () => ({
    cohorts: [],
    cursor_unavailable: false,
    next_cohort_id: null,
  }),
  listFailureRevisionPage: async () => ({ next: null, options: [] }),
  loadFailureActivation: async () => knownRevision,
  loadFailureAgentNames: async () => new Map(),
  loadFailureRevisionOptions: async () =>
    new Map([[knownRevision, { detail: "", id: knownRevision, label: "Revision 3" }]]),
}));

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Revisions the page cannot filter by: not an id at all, or not one of this factory's. */
const unusableRevision = fc.oneof(
  fc.string({ minLength: 1 }).filter((value) => !uuid.test(value)),
  fc.constantFrom(knownRevision.slice(0, -1), `${knownRevision}0`, "latest"),
  fc.array(fc.uuid(), { minLength: 1, maxLength: 2 }),
  fc.uuid({ version: 4 }).filter((id) => id !== knownRevision),
);
const filters = fc.record(
  {
    disposition: fc.constantFrom("open", "dismissed", "split"),
    symptom: fc.constantFrom("validation", "scorer"),
  },
  { requiredKeys: [] },
);

async function open(search: Record<string, string | string[]>) {
  const page = await FailureGroupsPage({
    params: Promise.resolve({ workspaceSlug: "paper" }),
    searchParams: Promise.resolve(search),
  });
  return new Response(await renderToReadableStream(page)).text();
}

describe("Failure groups page", () => {
  // Fix: c199b68c (#833)
  it("offers a link that clears an unusable revision and keeps every other list filter", async () => {
    await fc.assert(
      fc.asyncProperty(
        unusableRevision,
        filters,
        fc.option(fc.uuid({ version: 4 }), { nil: undefined }),
        async (revision, kept, after) => {
          const html = await open({
            ...kept,
            ...(after ? { after } : {}),
            factory: factory.id,
            revision,
          });
          const clear = [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)/g)].find(
            ([, , label]) => label === "Clear revision filter",
          );
          expect(clear, `recovery link in ${html.replace(/<[^>]*>/g, " ")}`).toBeDefined();
          const target = new URL(clear![1].replaceAll("&amp;", "&"), "https://wallie.test");
          expect(target.pathname).toBe("/w/paper/failure-groups");
          target.searchParams.delete("order");
          expect(Object.fromEntries(target.searchParams)).toEqual({ ...kept, factory: factory.id });
        },
      ),
      { numRuns: 60 },
    );
  });
});
