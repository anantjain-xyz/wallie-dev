// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { RunTranscriptPage } from "@/features/wallie/run-transcript-contracts";
import { RunTranscriptLive } from "@/features/wallie/run-transcript-live";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));

/** One page whose texts name the attempt that produced them. */
function page(attemptCount: number, sequences: number[], hasOlder: boolean): RunTranscriptPage {
  return {
    runId: "trial-run",
    runStatus: "success",
    attemptCount,
    expiredAt: null,
    entries: sequences.map((sequence) => ({
      id: `event:${attemptCount}:${sequence}`,
      kind: "text",
      payload: { text: `Attempt ${attemptCount} event ${sequence}` },
      createdAt: "2026-11-14T00:00:00.000Z",
      sequence,
      causationSequence: null,
      truncated: false,
    })),
    newerCursor: String(sequences.at(-1)),
    olderCursor: String(sequences[0]),
    hasOlder,
    hasNewer: false,
  };
}

describe("benchmark trial transcript", () => {
  // Fix: 1c52a740 (#928)
  it("shows a fetched page only if it belongs to the inspected attempt, also after the source changed", async () => {
    const attempt = fc.integer({ min: 1, max: 4 });
    await fc.assert(
      fc.asyncProperty(
        attempt,
        fc.oneof(fc.constant(null), attempt),
        fc.boolean(),
        async (inspected, other, sourceChanged) => {
          const returned = other ?? inspected;
          const responses = [
            // A changed source (409) makes the panel read the transcript again from its head.
            ...(sourceChanged ? [new Response(null, { status: 409 })] : []),
            Response.json(page(returned, [1, 2], false)),
          ];
          vi.stubGlobal("fetch", async () => responses.shift());
          const view = render(
            <RunTranscriptLive
              initialPage={page(inspected, [3, 4], true)}
              runId="trial-run"
              trialEndpoint="/trial/transcript"
              workspaceId="workspace"
            />,
          );
          try {
            fireEvent.click(screen.getByRole("button", { name: "Load earlier activity" }));
            await waitFor(() => {
              expect(responses).toHaveLength(0);
              expect(screen.queryByText("Loading earlier activity…")).toBeNull();
            });
            const attempts = screen
              .queryAllByText(/^Attempt \d+ event \d+$/)
              .map((node) => Number(node.textContent?.split(" ")[1]));
            expect(attempts.filter((shown) => shown !== inspected)).toEqual([]);
            const refused = screen.queryByRole("alert")?.textContent ?? "";
            expect(refused.includes("transcript isn’t available")).toBe(returned !== inspected);
            if (returned === inspected)
              expect(screen.getByText(`Attempt ${inspected} event 1`)).toBeTruthy();
          } finally {
            view.unmount();
            vi.unstubAllGlobals();
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
