// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reviewDelivery } from "./review-delivery.fixtures";
import { SessionReviewEvidenceView } from "./session-review-evidence";

vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));

type Revision = { base: string; head: string; pr: number; session: number };

const revisionKey = ({ base, head, pr, session }: Revision) => [session, pr, head, base].join();
const settle = (event: () => void) =>
  act(async () => {
    event();
    for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
  });

const view = ({ base, head, pr, session }: Revision) => {
  const sha = (digit: string) => digit.repeat(40);
  const value = reviewDelivery({
    pr: {
      baseSha: sha(base),
      draft: false,
      headSha: sha(head),
      number: pr,
      observedAt: null,
      repositoryFullName: "acme/app",
      repositoryUrl: "https://github.com/acme/app",
      state: "open",
      url: `https://github.com/acme/app/pull/${pr}`,
    },
  });
  return (
    <SessionReviewEvidenceView
      evidence={{ error: null, loading: false, refresh: async () => null, value }}
      historical={false}
      initialNow="2026-12-10T10:00:00Z"
      sessionId={`${session}0000000-0000-4000-8000-000000000000`}
    />
  );
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("code changes in the delivery panel", () => {
  // Fix: 524638b3 (#599)
  it("drops a loaded diff when the session, pull request, head or base changes, and flags a diff of any other head or base", async () => {
    const digit = fc.constantFrom("a", "b");
    const revision = fc.record({
      base: digit,
      head: digit,
      pr: fc.constantFrom(1, 2),
      session: fc.constantFrom(1, 2),
    });
    // Mostly one field changes, the case a coarser cache key misses.
    const change = fc.oneof(
      { arbitrary: fc.record({ base: digit }), weight: 3 },
      { arbitrary: fc.record({ head: digit }), weight: 2 },
      { arbitrary: fc.record({ session: fc.constantFrom(1, 2) }), weight: 1 },
      { arbitrary: revision, weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(
        revision,
        fc.array(fc.record({ change, served: fc.record({ base: digit, head: digit }) }), {
          maxLength: 4,
          minLength: 2,
        }),
        async (first, steps) => {
          cleanup();
          let fetches = 0;
          let served = { base: first.base, head: first.head };
          vi.stubGlobal("fetch", async () => {
            fetches += 1;
            return Response.json({
              diff: {
                additions: 1,
                baseSha: served.base.repeat(40),
                deletions: 0,
                draft: false,
                files: [
                  {
                    additions: 1,
                    blobUrl: null,
                    changes: 1,
                    deletions: 0,
                    filename: `loaded-${fetches}.ts`,
                    patch: null,
                    patchTruncated: false,
                    patchUnavailable: false,
                    previousFilename: null,
                    status: "modified",
                  },
                ],
                hasMore: false,
                headSha: served.head.repeat(40),
                limits: { maxFiles: 100, maxPatchCharacters: 24000, maxPatchLines: 400 },
                prNumber: first.pr,
                repositoryFullName: "acme/app",
                state: "open",
                truncated: false,
                url: `https://github.com/acme/app/pull/${first.pr}`,
              },
            });
          });
          const open = async () => {
            const show = screen.queryByRole("button", { name: "Show code changes" });
            if (show) await settle(() => fireEvent.click(show));
          };
          const shownFile = () => screen.getByText(/^loaded-\d+\.ts$/).textContent;

          const { rerender } = render(view(first));
          await open();
          let current: Revision = first;
          for (const step of steps) {
            const next: Revision = { ...current, ...step.change };
            const before = { fetches, file: shownFile() };
            const changed = revisionKey(next) !== revisionKey(current);
            if (changed) served = step.served;
            await settle(() => rerender(view(next)));
            await open();
            if (changed) expect(shownFile()).not.toBe(before.file);
            else expect({ fetches, file: shownFile() }).toEqual(before);
            const flagged = screen.queryByText(/cover different revisions/) !== null;
            expect(flagged).toBe(served.head !== next.head || served.base !== next.base);
            current = next;
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
