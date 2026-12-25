// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionStageStatus } from "./session-stage-status";

vi.mock("./execution-summary", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./execution-summary")>()),
  usePublishedExecution: () => ({ snapshot: null, unavailable: false }),
}));

const PHASES = ["in_progress", "awaiting_review", "approved", "rejected"] as const;

describe("SessionStageStatus", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // Fix: 598e6b58 (#1056)
  it("quotes the reviewer's latest feedback word for word exactly while the stage has changes requested", async () => {
    const written = fc.string({ minLength: 1 }).filter((text) => text.trim() !== "");
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...PHASES, "rejected" as const, "rejected" as const),
        fc.option(written),
        fc.integer({ max: 9, min: 1 }),
        async (phaseStatus, text, version) => {
          cleanup();
          const latestFeedback = text && { createdAt: "2026-12-01T10:00:00Z", text, version };
          vi.stubGlobal("fetch", async () => Response.json({ artifacts: [], latestFeedback }));
          const { container } = render(
            <SessionStageStatus
              feedback={{
                initialNow: "2026-12-01T12:00:00Z",
                refreshKey: "1",
                stageSlug: "plan",
              }}
              phaseStatus={phaseStatus}
              sessionId="session-1"
              stageId="stage-1"
              stageName="Plan"
            />,
          );
          await act(async () => {
            await new Promise((resolve) => setImmediate(resolve));
          });
          expect({
            phaseStatus,
            quoted: container.querySelector("blockquote")?.textContent ?? null,
          }).toEqual({ phaseStatus, quoted: phaseStatus === "rejected" ? text : null });
          if (phaseStatus === "rejected" && text)
            expect(container.textContent).toContain(`Feedback on Plan v${version}`);
        },
      ),
      { examples: [["rejected", "Shorten it.", 2]], numRuns: 30 },
    );
  });
});
