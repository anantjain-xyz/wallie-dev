// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PipelineCard } from "@/features/pipeline/pipeline-page-client";

import { SessionLedgerRow } from "./list/session-ledger-row";
import { LISTED_AT, listedSession, statusPairs } from "./list/session-list-item.fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

/** The status each surface announces; the row's decorative phone copy is left out. */
function announcedStatuses(pair: (typeof statusPairs)[number]) {
  const session = listedSession(pair);
  const { container } = render(
    <OverlayProvider>
      <div data-surface="board">
        <PipelineCard
          {...session}
          rejectionCount={0}
          initialNow={LISTED_AT}
          pullRequestsJson="[]"
          workspaceSlug="acme"
        />
      </div>
      <div data-surface="list">
        <SessionLedgerRow
          initialNow={LISTED_AT}
          scope="all"
          session={session}
          workspaceSlug="acme"
        />
      </div>
    </OverlayProvider>,
  );
  const read = (surface: string) =>
    [...container.querySelectorAll(`[data-surface="${surface}"] .ui-status`)]
      .filter((status) => !status.closest('[aria-hidden="true"]'))
      .map((status) => status.textContent);
  const statuses = { board: read("board"), list: read("list") };
  cleanup();
  return statuses;
}

describe("the status of a session", () => {
  // Fix: 04295d99 (#459)
  it("reads the same in the sessions list and on the pipeline board for every phase and newest run", () => {
    for (const pair of statusPairs) {
      const { board, list } = announcedStatuses(pair);
      expect(board, JSON.stringify(pair)).toHaveLength(1);
      expect(list, JSON.stringify(pair)).toEqual(board);
    }
  });

  // Fix: 82eb72de (#1048)
  it("shows a rejected session with a queued, started or running run as in progress on the list and the board, and otherwise lets only a failed run override the phase, or a canceled one a rejection", () => {
    const LABELS = {
      approved: "Approved",
      awaiting_review: "Awaiting review",
      in_progress: "In progress",
      rejected: "Changes requested",
    };
    for (const pair of statusPairs) {
      const { latestRunStatus, phaseStatus } = pair;
      const working = ["queued", "started", "running"].includes(latestRunStatus ?? "");
      const expected =
        latestRunStatus === "error"
          ? "Failed"
          : phaseStatus === "rejected" && latestRunStatus === "canceled"
            ? "Run stopped"
            : phaseStatus === "rejected" && working
              ? "In progress"
              : LABELS[phaseStatus];
      expect(announcedStatuses(pair), JSON.stringify(pair)).toEqual({
        board: [expected],
        list: [expected],
      });
    }
  });
});
