// @vitest-environment jsdom

import { render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { BrowserScreenshotInspector } from "@/features/wallie/browser-screenshot-evidence";

const runId = "ad11305b-0000-4000-8000-000000000001";
const sessionId = "ad11305b-0000-4000-8000-000000000002";
const commitSha = "a".repeat(40);
const treeSha = "b".repeat(40);
const assetId = (index: number) => `ad11305b-0000-4000-8000-0000000001${index}0`;

const identity = (index: number) => ({
  key: `check-${index}`,
  kind: "screenshot",
  path: "/fixture",
  policy: "isolated-fixture-v1",
});
const record = (index: number, state: "captured" | "failed" | "unavailable") =>
  state === "captured"
    ? {
        ...identity(index),
        status: state,
        browserSessionId: sessionId,
        manifest: {
          assetId: assetId(index),
          sha256: "c".repeat(64),
          contentType: "image/png",
          sizeBytes: 10,
        },
      }
    : {
        ...identity(index),
        status: state,
        reason: state === "failed" ? "capture_failed" : "runtime_unavailable",
      };

// jsdom has no layout, so it cannot scroll.
Element.prototype.scrollIntoView = () => undefined;

describe("screenshot links", () => {
  // Fix: ad11305b (#836)
  it("say the linked screenshot is unavailable exactly when none was captured with that ID, on a session, run or trial page", async () => {
    const states = fc.array(fc.constantFrom("captured", "failed", "unavailable"), {
      maxLength: 4,
    });
    await fc.assert(
      fc.asyncProperty(
        states,
        fc.integer({ min: 0, max: 5 }),
        fc.constantFrom("original" as const, "output" as const, "run" as const, "session" as const),
        async (records, linked, page) => {
          vi.stubGlobal("fetch", async () =>
            Response.json({
              browserEvidence: [
                {
                  runId,
                  attemptCount: 1,
                  commitSha,
                  treeSha,
                  createdAt: "2026-11-14T00:00:00.000Z",
                  records: records.map((state, index) => record(index, state)),
                },
              ],
            }),
          );
          const side = page === "original" || page === "output" ? page : null;
          window.location.hash = `#${side ? `${side}-` : ""}browser-screenshot-${assetId(linked)}`;
          const view = render(
            <BrowserScreenshotInspector
              {...(side
                ? {
                    trial: {
                      endpoint: "/trial/evidence",
                      side,
                      runId,
                      attemptCount: 1,
                      commitSha,
                      treeSha,
                    },
                  }
                : page === "run"
                  ? { runId, sessionId }
                  : { artifactId: runId, sessionId })}
            />,
          );
          try {
            await waitFor(() => expect(screen.queryByText(/^Loading screenshot/)).toBeNull());
            expect(screen.queryByText("Screenshot evidence is unavailable.")).toBeNull();
            const missing = records[linked] !== "captured";
            expect(Boolean(screen.queryByText("The linked screenshot is unavailable."))).toBe(
              missing,
            );
            // A link that leads nowhere is not the same as a run without screenshots.
            expect(screen.queryByText("No screenshots were recorded for this run.")).toBeNull();
          } finally {
            view.unmount();
            window.location.hash = "";
            vi.unstubAllGlobals();
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
