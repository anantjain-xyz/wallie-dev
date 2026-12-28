// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import {
  artifactId,
  button,
  minute,
  openPage,
  requestChanges,
  reviewableSession,
  serve,
  sessionId,
  settle,
  stages,
} from "./session-detail-page.fixtures";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions/7",
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: () => () => undefined,
}));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => {
    const channel = { on: () => channel };
    return { channel: () => channel, removeChannel: () => undefined };
  },
}));

setUpOverlayDom();

const queued = (stage: number, version: number) => ({
  archivedAt: null,
  artifactVersion: version,
  currentArtifactId: artifactId,
  currentStage: stages[stage],
  currentStageId: stages[stage]!.id,
  feedbackBatchId: "batch",
  id: sessionId,
  phaseStatus: "rejected",
  rejectionCount: 1,
  revisionGeneration: "job",
  revisionJobId: "job",
  revisionRunId: "run",
  updatedAt: minute(9),
});

describe("the artifact under review", () => {
  // Fix: 95b3e4c1 (#866)
  it("stays the same element on the page while a rejection is pending, and after any answer but an accepted one", async () => {
    const answers = fc.constantFrom<"accepted" | "lost" | number>(
      "accepted",
      400,
      403,
      409,
      500,
      503,
      "lost",
    );
    await fc.assert(
      fc.asyncProperty(
        answers,
        fc.integer({ min: 0, max: 2 }),
        fc.integer({ min: 1, max: 4 }),
        async (answer, stage, version) => {
          const response = Promise.withResolvers<Response>();
          const sent = serve(() => response.promise);
          const { slug: currentStageSlug, id: currentStageId } = stages[stage]!;
          await openPage({
            ...reviewableSession,
            artifacts: [
              { ...reviewableSession.artifacts[0]!, stageSlug: currentStageSlug, version },
            ],
            currentArtifactVersion: version,
            currentStageId,
            currentStageSlug,
          });
          const artifact = screen.getByText("Formatted artifact");

          await requestChanges("Keep the focus visible.");
          expect(sent.filter(({ path }) => path.endsWith("/phase-action"))).toHaveLength(1);
          expect(artifact.isConnected, "while the rejection is pending").toBe(true);

          if (typeof answer === "number")
            response.resolve(Response.json({ code: "stale_version" }, { status: answer }));
          else if (answer === "lost") response.reject(new TypeError("Failed to fetch"));
          else response.resolve(Response.json(queued(stage, version)));
          await settle(2);
          // An accepted rejection moves the page on to the new run.
          if (answer !== "accepted") expect(artifact.isConnected, `after ${answer}`).toBe(true);
        },
      ),
      { numRuns: 12 },
    );
  });
});

describe("a decision refused by a stopped workflow", () => {
  it.each([
    [
      "workflow_paused",
      "approve",
      "The workflow is paused. A factory manager must resume it before you can approve.",
    ],
    [
      "workflow_paused",
      "reject",
      "The workflow is paused. A factory manager must resume it before you can request changes.",
    ],
    [
      "workflow_canceled",
      "approve",
      "The workflow was canceled, so no more stages can run. Start a new session to continue.",
    ],
    [
      "workflow_canceled",
      "reject",
      "The workflow was canceled, so no more stages can run. Start a new session to continue.",
    ],
  ] as const)("%s: explains why the reviewer cannot %s", async (reason, action, sentence) => {
    serve(() => Response.json({ code: "invalid_state", reason }, { status: 409 }));
    await openPage(reviewableSession);
    if (action === "approve") {
      fireEvent.click(button(/^Approve Plan/)!);
      await settle(2);
    } else {
      await requestChanges("Keep this note.");
      expect(screen.getByLabelText<HTMLTextAreaElement>("Feedback for Wallie").value).toBe(
        "Keep this note.",
      );
    }
    expect(screen.getAllByText(sentence).length).toBeGreaterThan(0);
  });
});
