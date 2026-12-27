import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { factoryAutomationSnapshotSchema } from "@/lib/factory-automations/contracts";

import AutomationsPage from "./page";

const id = (n: number) => `69a90000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ruleId, revisionId, archivedFactoryId, foreignFactoryId] = [id(10), id(11), id(3), id(4)];
const createdAt = "2026-11-25T00:00:00Z";
const rule = factoryAutomationSnapshotSchema.parse({
  archivedAt: null,
  automationId: ruleId,
  draftRevisionId: revisionId,
  publishedRevisionId: null,
  revision: {
    createdAt,
    createdByMemberId: id(20),
    definition: {
      budgetPayerMemberId: id(20),
      credentialBindingId: id(21),
      executionGrant: { id: id(22), version: 1 },
      filters: { projectIds: [], stateIds: ["ready"], teamIds: [] },
      name: "Start ready issues",
      servicePrincipalId: id(23),
      target: { agentId: id(24), definitionRevisionId: id(25), kind: "agent" },
      trigger: { kind: "issue-state" },
    },
    id: revisionId,
    revision: 1,
  },
});
const mocks = vi.hoisted(() => ({ factories: vi.fn(), operator: vi.fn() }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => "/w/paper/automations",
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => mocks.factories(),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => mocks.operator(),
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    supabase: {},
    user: { id: "viewer" },
    workspace: { id: id(1), slug: "paper" },
  }),
}));
vi.mock("@/lib/factory-automations/service", () => ({
  listFactoryAutomations: async () => ({ automations: [rule], nextCursor: null }),
  readAutomationAdmissionControl: async () => null,
  readFactoryAutomation: async (
    _client: unknown,
    { automationId }: { automationId: string },
    selection: { revisionId?: string },
  ) =>
    automationId === ruleId && [undefined, revisionId].includes(selection.revisionId) ? rule : null,
}));
vi.mock("@/lib/factory-automations/operator-data", () => ({
  listFactoryAutomationOccurrenceHistory: async () => null,
  loadAutomationRepositories: async () => [],
  loadAutomationRevisionNames: async () => null,
  loadFactoryAutomationSetup: async () => null,
}));
vi.mock("@/features/factory-automations/automation-editor", () => ({
  AutomationEditor: () => null,
}));
vi.mock("@/features/factory-automations/automation-revision-summary", () => ({
  AutomationRevisionSummary: () => null,
}));

const activeFactories = (count: number): FactorySelectionOption[] =>
  Array.from({ length: count }, (_, index) => ({
    canManage: true,
    id: id(30 + index),
    isDefault: index === 0,
    name: `Factory ${index}`,
    status: "active",
  }));
const unmanageable: FactorySelectionOption[] = [
  { canManage: true, id: archivedFactoryId, isDefault: false, name: "Old", status: "archived" },
  { canManage: false, id: foreignFactoryId, isDefault: false, name: "Theirs", status: "active" },
];
const maybe = <T,>(value: fc.Arbitrary<T>, weight = 1) =>
  fc.oneof(
    { arbitrary: fc.constant(undefined), weight: 3 },
    { arbitrary: value, weight },
    { arbitrary: fc.oneof(fc.string(), fc.array(fc.string(), { maxLength: 2 })), weight: 1 },
  );
const anyQuery = fc.record({
  afterId: maybe(fc.uuid()),
  automation: maybe(fc.constantFrom(ruleId, ruleId, id(99)), 4),
  factory: maybe(
    fc.constantFrom(id(30), id(30), archivedFactoryId, foreignFactoryId, id(98), "all"),
    6,
  ),
  historyBefore: maybe(fc.constant(createdAt)),
  historyBeforeId: maybe(fc.uuid()),
  lastFactory: fc.oneof(
    { arbitrary: fc.constant(undefined), weight: 12 },
    { arbitrary: fc.constantFrom(id(30), id(98)), weight: 1 },
  ),
  mode: maybe(fc.constant("new")),
  revision: maybe(fc.constantFrom(revisionId, id(97))),
});

/** Well-formed links into a manageable factory, whose rule or revision may be gone. */
const wellFormedLink = fc.record({
  afterId: fc.option(fc.uuid(), { nil: undefined }),
  automation: fc.constantFrom(undefined, ruleId, id(99)),
  factory: fc.constant(id(30)),
  revision: fc.constantFrom(undefined, revisionId, id(97)),
});
const query: fc.Arbitrary<Record<string, string | string[] | undefined>> = fc.oneof(
  { arbitrary: anyQuery, weight: 3 },
  { arbitrary: wellFormedLink, weight: 1 },
);

describe("Automations page", () => {
  // Fix: ff0c2ff4 (#824)
  it("never answers a manager of a factory with a 404, only with Automations or a way back to it", async () => {
    await fc.assert(
      fc.asyncProperty(
        query,
        fc.integer({ min: 1, max: 2 }),
        fc.boolean(),
        async (search, count, operator) => {
          mocks.factories.mockReturnValue([...activeFactories(count), ...unmanageable]);
          mocks.operator.mockReturnValue(operator);
          const page = await AutomationsPage({
            params: Promise.resolve({ workspaceSlug: "paper" }),
            searchParams: Promise.resolve(search),
          });
          const html = await new Response(await renderToReadableStream(page)).text();
          if (search.lastFactory !== undefined) return;
          expect(html.replace(/<[^>]*>/g, " ")).toMatch(/automation/i);
          // Without a factory in the link, the header picker asks for one of several.
          if (!html.includes("Choose a factory"))
            expect(html).toMatch(/<a [^>]*href="\/w\/paper\/automations/);
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: 42b07149 (#945)
  it("leads from every unavailable automation or revision back to the same factory and list page", async () => {
    const uuid = fc.uuid();
    const optional = fc.option(uuid, { nil: undefined });
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(uuid, { maxLength: 4, minLength: 1 }),
        fc.nat(),
        fc.record({ afterId: optional, automation: uuid, revision: optional }),
        async (factories, pick, link) => {
          mocks.factories.mockReturnValue(
            factories.map((id, n) => ({
              canManage: true,
              id,
              isDefault: n === 0,
              name: `Factory ${n}`,
              status: "active",
            })),
          );
          mocks.operator.mockReturnValue(true);
          const factory = factories[pick % factories.length]!;
          const page = await AutomationsPage({
            params: Promise.resolve({ workspaceSlug: "paper" }),
            searchParams: Promise.resolve({ ...link, factory }),
          });
          const html = await new Response(await renderToReadableStream(page)).text();
          expect(html).toContain("Automation or revision unavailable");
          const [, href] = /<a [^>]*href="([^"]+)"[^>]*>(?:(?!<\/a>).)*Back to automations/.exec(
            html,
          )!;
          const back = new URL(href!.replaceAll("&amp;", "&"), "https://wallie.test");
          expect(back.pathname).toBe("/w/paper/automations");
          expect(Object.fromEntries(back.searchParams)).toEqual({
            factory,
            ...(link.afterId ? { afterId: link.afterId } : {}),
          });
        },
      ),
      { numRuns: 60 },
    );
  });
});
