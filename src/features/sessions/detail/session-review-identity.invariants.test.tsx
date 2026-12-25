// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fc from "fast-check";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { SessionReviewBar, type SessionReviewArtifact } from "./session-review-bar";

const opened = vi.hoisted(() => ({ threads: [] as unknown[] }));

// The panel loads its own threads; here it only reports which one it was told to open.
vi.mock("@/features/sessions/review/review-panel", () => ({
  ArtifactReviewPanel: function ArtifactReviewPanel(props: Record<string, unknown>) {
    const { artifactId, artifactVersion, initialThreadId } = props;
    useEffect(() => {
      opened.threads.push({ artifactId, artifactVersion, threadId: initialThreadId });
    }, [artifactId, artifactVersion, initialThreadId]);
    return null;
  },
}));

type BarProps = Partial<Parameters<typeof SessionReviewBar>[0]>;

function bar(props: BarProps) {
  return (
    <OverlayProvider>
      <SessionReviewBar
        approveLabel="Approve stage"
        mode={{ canApprove: true, kind: "reviewable" }}
        onApprove={() => undefined}
        onReject={async () => "accepted"}
        phaseActionPending={null}
        reviewArtifact={null}
        {...props}
      />
    </OverlayProvider>
  );
}

const same = (left: SessionReviewArtifact | null, right: SessionReviewArtifact | null) =>
  JSON.stringify(left) === JSON.stringify(right);

describe("SessionReviewBar", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // Fix: 954f1450 (#542)
  it("sends requested changes only for the artifact shown when the dialog opened, however often it is replaced", async () => {
    // Replacements may share the id, stage or version of the artifact on show.
    const artifact = fc.record({
      artifactId: fc.constantFrom("artifact-1", "artifact-2"),
      stageId: fc.constantFrom("stage-1", "stage-2"),
      version: fc.constantFrom(1, 2),
    });
    await fc.assert(
      fc.asyncProperty(
        artifact,
        fc.array(fc.option(artifact), { maxLength: 4 }),
        async (opened, replacements) => {
          cleanup();
          const sent: Array<SessionReviewArtifact | null> = [];
          const onReject: BarProps["onReject"] = async (_note, target) => {
            sent.push(target);
            return "accepted";
          };
          const view = render(bar({ onReject, reviewArtifact: opened }));
          fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
          fireEvent.change(await screen.findByLabelText("Feedback for Wallie"), {
            target: { value: "Sharpen the scope." },
          });
          for (const reviewArtifact of replacements)
            view.rerender(bar({ onReject, reviewArtifact }));
          await act(async () => {
            fireEvent.click(
              within(screen.getByRole("dialog")).getByRole("button", { name: "Queue rerun" }),
            );
          });
          const live = replacements.length ? (replacements.at(-1) ?? null) : opened;
          expect({ live, opened, sent }).toEqual({
            live,
            opened,
            sent: same(live, opened) ? [opened] : [],
          });
        },
      ),
      {
        examples: [
          [{ artifactId: "artifact-1", stageId: "stage-1", version: 1 }, []],
          [
            { artifactId: "artifact-1", stageId: "stage-1", version: 1 },
            [{ artifactId: "artifact-2", stageId: "stage-2", version: 1 }],
          ],
        ],
        numRuns: 15,
      },
    );
  });

  // Fix: bd0903ad (#822)
  it("offers to open the blocking thread it names, wherever it is, whenever approval is blocked by one", async () => {
    const stageNames = { build: "Building", plan: "Planning" };
    const target = fc.record({
      artifactId: fc.uuid(),
      artifactVersion: fc.integer({ max: 9, min: 1 }),
      stageSlug: fc.constantFrom("plan", "build"),
      threadId: fc.uuid(),
    });
    const count = fc.integer({ max: 30, min: 1 });
    await fc.assert(
      fc.asyncProperty(count, target, async (blockingCount, blockingTarget) => {
        cleanup();
        opened.threads = [];
        // Like the route: the thread is named only when the page asks for it.
        vi.stubGlobal("fetch", async (path: string) => {
          const include = new URL(path, "http://localhost").searchParams.get("include");
          return Response.json({
            blockingCount,
            ...(include === "blockingTarget" ? { blockingTarget } : {}),
            reviewRevision: 7,
          });
        });
        render(
          bar({
            reviewArtifact: { artifactId: "artifact-1", stageId: "stage-1", version: 1 },
            sessionId: "session-1",
            stageNames,
          }),
        );
        const place = `${stageNames[blockingTarget.stageSlug]} · Version ${blockingTarget.artifactVersion}`;
        await screen.findByText(new RegExp(`^Resolve ${blockingCount} blocking request`));
        const names = screen.getAllByRole("button").map(({ textContent }) => textContent);
        expect(names).toContain(`Open blocking request (${place})`);
        expect(screen.getByRole("button", { name: "Approve stage" })).toHaveProperty(
          "disabled",
          true,
        );
        fireEvent.click(screen.getByRole("button", { name: /^Open blocking request/ }));
        const { artifactId, artifactVersion, threadId } = blockingTarget;
        await waitFor(() =>
          expect(opened.threads).toEqual([{ artifactId, artifactVersion, threadId }]),
        );
      }),
      { numRuns: 20 },
    );
  });
});
