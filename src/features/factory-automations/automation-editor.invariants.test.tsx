// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { factoryAutomationSnapshotSchema } from "@/lib/factory-automations/contracts";

import { AutomationEditor } from "./automation-editor";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));

const id = (n: number) => `66410000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ruleId, liveId, draftId, laterId] = [id(10), id(11), id(12), id(13)];
const snapshot = (ids: {
  automationId: string;
  draftRevisionId: string;
  publishedRevisionId: string | null;
  revisionId: string;
}) =>
  factoryAutomationSnapshotSchema.parse({
    automationId: ids.automationId,
    draftRevisionId: ids.draftRevisionId,
    publishedRevisionId: ids.publishedRevisionId,
    archivedAt: null,
    revision: {
      id: ids.revisionId,
      revision: 2,
      createdAt: "2026-11-23T22:00:00Z",
      createdByMemberId: id(1),
      definition: {
        name: "Release checklist",
        target: { kind: "agent", definitionRevisionId: id(2), agentId: id(3) },
        executionGrant: { id: id(4), version: 1 },
        servicePrincipalId: id(5),
        budgetPayerMemberId: id(1),
        credentialBindingId: id(6),
        trigger: { kind: "schedule", cron: "0 9 * * *", timeZone: "Etc/UTC" },
        filters: {},
      },
    },
  });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Fix: 1dc0e119 (#931)
it("calls a draft published only when the receipt names this automation and this draft, both as its revision and as the published one", async () => {
  const wrong: string[] = [];
  const initial = snapshot({
    automationId: ruleId,
    draftRevisionId: draftId,
    publishedRevisionId: liveId,
    revisionId: draftId,
  });
  for (const automationId of [ruleId, id(20)])
    for (const revisionId of [draftId, liveId, laterId])
      for (const publishedRevisionId of [draftId, liveId, laterId, null])
        for (const draftRevisionId of [draftId, laterId]) {
          const receipt = { automationId, draftRevisionId, publishedRevisionId, revisionId };
          vi.stubGlobal(
            "fetch",
            vi.fn(async () => Response.json({ automation: snapshot(receipt) })),
          );
          const view = render(
            <AutomationEditor
              factoryId={id(8)}
              initial={initial}
              revisionSelected={false}
              setup={null}
              setupFailed={false}
              workspaceId={id(9)}
              workspaceSlug="fixture"
            />,
          );
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Publish revision" }));
          });
          const matches =
            automationId === ruleId && revisionId === draftId && publishedRevisionId === draftId;
          const published = screen.queryByText("Revision 2 published.") !== null;
          const unconfirmed = screen.queryByText(/Couldn’t confirm the update/) !== null;
          if (published !== matches || unconfirmed === matches)
            wrong.push(`${JSON.stringify(receipt)} shown as ${published ? "" : "not "}published`);
          view.unmount();
        }
  expect(wrong).toEqual([]);
});
