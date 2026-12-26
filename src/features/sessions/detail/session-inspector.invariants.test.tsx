// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionReviewSession } from "@/features/sessions/detail/data";
import { SessionInspector } from "@/features/sessions/detail/session-inspector";
import type { WorkflowInspectionHeader } from "@/lib/factory-workflows/inspection-contracts";

import { openPage } from "./session-detail-page.fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/1",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const session: SessionReviewSession = {
  archivedAt: null,
  artifacts: [],
  attachments: [],
  createdAt: "2026-07-17T10:00:00.000Z",
  currentArtifactId: null,
  currentArtifactVersion: 1,
  currentStageId: "stage-plan",
  currentStageSlug: "plan",
  id: "11111111-1111-4111-8111-111111111111",
  linearIssueId: null,
  linearIssueUrl: null,
  number: 1,
  phaseCompletions: [],
  phaseStatus: "awaiting_review",
  pipeline: { stages: [] },
  promptMd: "",
  pullRequests: [],
  rejectionCount: 0,
  title: "Session",
  updatedAt: "2026-07-17T11:00:00.000Z",
};

const pullRequests = fc.array(
  fc.record({
    pullRequestNumber: fc.option(fc.integer({ min: 1 })),
    pullRequestUrl: fc.option(fc.webUrl()),
  }),
  { maxLength: 3 },
);

describe("SessionInspector", () => {
  // Fix: d0d851d5 (#124)
  it("starts the session context row with its links when there are any and never with an empty box", () => {
    fc.assert(
      fc.property(
        fc.option(fc.webUrl()),
        pullRequests,
        fc.boolean(),
        fc.boolean(),
        (url, links, hasPrompt, unlinked) => {
          cleanup();
          const linearIssueUrl = unlinked ? null : url;
          const linked = !unlinked && (url !== null || links.some((link) => link.pullRequestUrl));
          const item: SessionReviewSession = {
            ...session,
            linearIssueId: linearIssueUrl ? "WAL-1" : null,
            linearIssueUrl,
            promptMd: hasPrompt ? "Build it" : "",
            pullRequests: (unlinked ? [] : links).map((link, index) => ({
              ...link,
              branchName: `wallie/${index}`,
              id: `pr-${index}`,
              isDraft: null,
              pullRequestState: null,
              repositoryFullName: null,
              repositoryHtmlUrl: null,
              updatedAt: session.updatedAt,
            })),
          };
          const view = render(
            <SessionInspector
              creatorDisplayName={null}
              initialNow={session.updatedAt}
              repository={null}
              session={item}
            />,
          );
          const row = view.getByRole("button", { name: "Conversation" }).parentElement!;
          for (const child of row.children) expect(child.textContent?.trim()).not.toBe("");
          expect(row.firstElementChild!.querySelector("a") !== null).toBe(linked);
        },
      ),
      { numRuns: 30 },
    );
  });
});

const states = ["running", "paused", "canceled"] as const;
it.each(states.flatMap((state) => [true, false].map((archived) => ({ state, archived }))))(
  "offers workflow controls and settings on a session page only outside an archived factory ($state, archived: $archived)",
  async ({ archived, state }) => {
    const { id } = session;
    const header: WorkflowInspectionHeader = {
      root: {
        sessionId: id,
        sessionNumber: 1,
        workspaceId: id,
        factoryId: id,
        workflowId: id,
        graphRevisionId: id,
        workflowDigest: "a".repeat(64),
        generation: 1,
        lifecycleStatus: state,
        canManage: true,
      },
      subject: { sessionId: id, sessionNumber: 1, runId: null },
    };
    vi.stubGlobal("fetch", async (url: string) =>
      url.includes("workflow-inspection")
        ? Response.json({ ...header, events: [], budget: null, nextCursor: null })
        : Response.json({}, { status: 503 }),
    );
    await openPage(session, { archivedFactory: archived, workflowInspection: header });
    fireEvent.click(screen.getByRole("button", { name: "Workflow" }));
    await screen.findByText("Workflow root · Session #1");
    expect({
      controls: screen.queryAllByRole("button", { name: /^(Pause|Resume|Cancel) workflow$/ })
        .length,
      settings: screen.queryAllByRole("link", { name: "Open workflow settings" }).length,
    }).toEqual({
      controls: archived || state === "canceled" ? 0 : 2,
      settings: archived ? 0 : 1,
    });
  },
);
