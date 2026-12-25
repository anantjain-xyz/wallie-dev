import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";

import type { AutomationScheduleEvidence } from "@/features/factory-automations/automation-schedule-preview";
import { factoryAutomationSnapshotSchema } from "@/lib/factory-automations/contracts";

import AutomationsPage from "./page";

const id = (n: number) => `69a90000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ruleId, liveId, draftId, factoryId] = [id(10), id(11), id(12), id(30)];
const rule = (revisionId: string) =>
  factoryAutomationSnapshotSchema.parse({
    archivedAt: null,
    automationId: ruleId,
    draftRevisionId: draftId,
    publishedRevisionId: liveId,
    revision: {
      createdAt: "2026-11-25T00:00:00Z",
      createdByMemberId: id(20),
      definition: {
        budgetPayerMemberId: id(20),
        credentialBindingId: id(21),
        executionGrant: { id: id(22), version: 1 },
        filters: {},
        name: "Nightly checks",
        servicePrincipalId: id(23),
        target: { agentId: id(24), definitionRevisionId: id(25), kind: "agent" },
        trigger: { kind: "schedule", cron: "0 9 * * *", timeZone: "Etc/UTC" },
      },
      id: revisionId,
      revision: revisionId === liveId ? 1 : 2,
    },
  });
const mocks = vi.hoisted(() => ({ paused: vi.fn(), schedule: vi.fn() }));

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => "/w/paper/automations",
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: async () => [
    { canManage: true, id: factoryId, isDefault: true, name: "Release", status: "active" },
  ],
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => true,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    supabase: {},
    user: { id: "viewer" },
    workspace: { id: id(1), slug: "paper" },
  }),
}));
vi.mock("@/lib/factory-automations/service", () => ({
  listFactoryAutomations: async () => ({ automations: [rule(draftId)], nextCursor: null }),
  readAutomationAdmissionControl: async () => ({
    automationId: ruleId,
    generation: 1,
    maxConcurrentSessions: 1,
    paused: mocks.paused(),
  }),
  readFactoryAutomation: async (
    _client: unknown,
    _scope: unknown,
    { revisionId = draftId }: { revisionId?: string },
  ) => rule(revisionId),
}));
vi.mock("@/lib/factory-automations/schedule-service", () => ({
  previewFactoryAutomationSchedule: () => mocks.schedule(),
}));
vi.mock("@/lib/factory-automations/operator-data", () => ({
  listFactoryAutomationOccurrenceHistory: async () => null,
  loadAutomationRepositories: async () => [],
  loadAutomationRevisionNames: async () => null,
  loadFactoryAutomationSetup: async () => null,
}));

const instant = "2030-01-07T10:00:00Z";
const evidence: NonNullable<AutomationScheduleEvidence> = {
  asOf: instant,
  current: true,
  archived: false,
  paused: false,
  available: true,
  next: [instant],
  catchUp: { through: instant, occurrenceAt: instant },
  lastResume: null,
};
/** How reading the schedule can go: never answered, refused, or answered. */
const outcomes = fc.oneof(
  fc.constant(() => new Promise<never>(() => undefined)),
  fc.constant(() => Promise.reject(new Error("Schedule unavailable"))),
  fc
    .constantFrom<AutomationScheduleEvidence>(
      null,
      { ...evidence, available: false, next: [] },
      evidence,
      { ...evidence, paused: true, catchUp: null, lastResume: evidence.catchUp },
    )
    .map((answer) => () => Promise.resolve(answer)),
);

/** Everything the server can send before it has to wait for data. */
async function htmlSoFar(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let html = "";
  for (;;) {
    const next = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setImmediate(() => resolve(null))),
    ]);
    if (!next?.value) break;
    html += decoder.decode(next.value, { stream: true });
  }
  void reader.cancel();
  return html;
}

// Fix: 17dc793d (#979)
it("offers Pause or Resume in the first HTML of an automation, whether its schedule loads, fails or never answers", async () => {
  await fc.assert(
    fc.asyncProperty(
      outcomes,
      fc.boolean(),
      fc.constantFrom(undefined, draftId, liveId),
      async (schedule, paused, revision) => {
        mocks.schedule.mockImplementation(schedule);
        mocks.paused.mockReturnValue(paused);
        const page = await AutomationsPage({
          params: Promise.resolve({ workspaceSlug: "paper" }),
          searchParams: Promise.resolve({ automation: ruleId, factory: factoryId, revision }),
        });
        const html = await htmlSoFar(await renderToReadableStream(page));
        const buttons = html.match(/<button\b[^]*?<\/button>/g) ?? [];
        const controls = buttons.filter((button) => /(Pause|Resume) new sessions/.test(button));
        expect(controls).toHaveLength(1);
        expect(controls[0]).toContain(paused ? "Resume new sessions" : "Pause new sessions");
        expect(controls[0]).not.toMatch(/^<button[^>]* disabled=/);
      },
    ),
    { numRuns: 40 },
  );
});
