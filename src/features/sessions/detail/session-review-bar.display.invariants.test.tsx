// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { SessionReviewBar } from "./session-review-bar";
import type { ApprovalReviewDelivery } from "./use-approval-review";

afterEach(cleanup);

const states: ApprovalReviewDelivery["state"][] = [
  "unknown",
  "checking",
  "blocked",
  "ready",
  "merged",
  "closed",
];
const deliveries: Array<ApprovalReviewDelivery | null> = [
  null,
  ...states.flatMap((state) =>
    [true, false].map((required) => ({ blockers: [], required, state })),
  ),
];

/** What the footer offers for a page verification state and an answered approval review. */
function approveIsEnabled(
  verificationState: ApprovalReviewDelivery["state"] | undefined,
  delivery: ApprovalReviewDelivery | null,
  blockingCount: number,
) {
  render(
    <OverlayProvider>
      <SessionReviewBar
        approvalReview={{
          confirmedRevision: 7,
          error: null,
          refresh: vi.fn(),
          value: { blockingCount, delivery, reviewRevision: 7 },
        }}
        approveLabel="Approve stage"
        mode={{ canApprove: true, kind: "reviewable" }}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        phaseActionPending={null}
        reviewArtifact={{ artifactId: "artifact", stageId: "stage", version: 1 }}
        sessionId="session"
        verificationState={verificationState}
      />
    </OverlayProvider>,
  );
  const enabled = !screen.getByRole<HTMLButtonElement>("button", { name: "Approve stage" })
    .disabled;
  cleanup();
  return enabled;
}

describe("SessionReviewBar", () => {
  // Fix: bd0903ad (#822)
  it("enables Approve only without an open blocking request and while every gate says ready: the approval review where it is required, and with it the page's PR verification where there is one", () => {
    for (const verification of [undefined, ...states])
      for (const delivery of deliveries)
        for (const blockingCount of [0, 1])
          expect(
            approveIsEnabled(verification, delivery, blockingCount),
            JSON.stringify({ blockingCount, delivery, verification: verification ?? "none" }),
          ).toBe(
            blockingCount === 0 &&
              (verification === undefined
                ? !delivery?.required || delivery.state === "ready"
                : verification === "ready" &&
                  delivery?.required === true &&
                  delivery.state === "ready"),
          );
  });
});
