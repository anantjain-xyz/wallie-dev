// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";

import { reviewDelivery } from "./review-delivery.fixtures";
import { SessionPullRequestBanner } from "./session-pull-request-banner";

afterEach(cleanup);

describe("pull request banner on phones", () => {
  // Fix: 8092aa34 (#1126)
  it("stacks its links below its text, wraps the links, and lets a long repository name break, in every state", async () => {
    const styleOf = await createClassStyler();
    const time = "2026-12-10T09:30:00Z";
    const hold = fc.option(
      fc.constantFrom(
        { outcome: null, releasedAt: null, status: "held" },
        { outcome: "repair_started", releasedAt: time, status: "released" },
        { outcome: "timed_out", releasedAt: time, status: "released" },
      ),
    );
    fc.assert(
      fc.property(
        fc.integer({ max: 39, min: 18 }),
        fc.record({
          name: fc.stringMatching(/^[a-z]{1,90}$/),
          owner: fc.stringMatching(/^[a-z]{1,39}$/),
        }),
        fc.uniqueArray(fc.integer({ max: 99_999, min: 1 }), { maxLength: 4, minLength: 1 }),
        fc.record({
          archived: fc.boolean(),
          draft: fc.boolean(),
          hold,
          phaseStatus: fc.constantFrom("in_progress", "awaiting_review", "rejected"),
          state: fc.constantFrom("ready", "blocked", "checking", "unknown", "closed"),
        }),
        (widthRem, { name, owner }, numbers, { archived, draft, hold, phaseStatus, state }) => {
          cleanup();
          const repository = `${owner}/${name}`;
          const url = (number: number) => `https://github.com/${repository}/pull/${number}`;
          const base = reviewDelivery();
          render(
            <SessionPullRequestBanner
              canOpenReview
              delivery={reviewDelivery({
                evaluation: { ...base.evaluation, state },
                pr: {
                  baseSha: null,
                  draft,
                  headSha: null,
                  number: numbers[0],
                  observedAt: null,
                  repositoryFullName: repository,
                  repositoryUrl: null,
                  state: "open",
                  url: url(numbers[0]!),
                },
                reviewHold: hold && {
                  ...hold,
                  blockers: [],
                  deadlineAt: time,
                  observedAt: time,
                  startedAt: time,
                },
              })}
              repositoryFullName={repository}
              session={{
                archivedAt: archived ? time : null,
                currentArtifactId: "10000000-0000-4000-8000-000000000000",
                id: "session-1",
                phaseStatus,
                pullRequests: numbers.map((number) => ({
                  id: `pr-${number}`,
                  pullRequestNumber: number,
                  pullRequestUrl: url(number),
                })),
              }}
            />,
          );
          const style = (element: Element) =>
            styleOf(element.getAttribute("class") ?? "", { coarsePointer: true, widthRem });
          const banner = screen.getByRole("region", { name: "Pull request" });
          const location = screen.getByText((text) => text.startsWith(`${repository} #`));
          const links = screen.getAllByRole("link");
          expect(links).toHaveLength(numbers.length);

          expect(style(location)["overflow-wrap"]).toBe("anywhere");
          expect(style(location)["white-space"]).not.toBe("nowrap");

          const row = links[0]!.parentElement!;
          expect(style(row)["flex-wrap"]).toBe("wrap");
          expect(style(row)["max-width"]).toBe("100%");
          for (const control of banner.querySelectorAll("a, button"))
            expect(control.parentElement).toBe(row);

          let shared = row.parentElement!;
          while (!shared.contains(location)) shared = shared.parentElement!;
          expect(style(shared)["flex-direction"]).toBe("column");
          const order = location.compareDocumentPosition(row);
          expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        },
      ),
      { numRuns: 30 },
    );
  });
});
