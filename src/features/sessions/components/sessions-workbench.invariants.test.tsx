import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PipelineCard } from "@/features/pipeline/pipeline-page-client";
import { SessionLedgerRow } from "@/features/sessions/list/session-ledger-row";
import type { SessionListItem, SessionPhaseStatus } from "@/features/sessions/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const phases: SessionPhaseStatus[] = ["in_progress", "awaiting_review", "approved", "rejected"];
const runs = [null, "queued", "started", "running", "success", "error", "canceled"] as const;

const session = fc.record<SessionListItem>({
  archivedAt: fc.constant(null),
  createdAt: fc.constant("2026-09-07T10:00:00Z"),
  currentArtifactVersion: fc.nat({ max: 9 }),
  currentStageId: fc.constant("plan"),
  currentStageName: fc.string(),
  currentStagePosition: fc.nat({ max: 9 }),
  currentStageSlug: fc.constant("plan"),
  id: fc.uuid(),
  latestRunStatus: fc.constant(null),
  linearIssueId: fc.constant(null),
  linearIssueUrl: fc.constant(null),
  number: fc.integer({ max: 99_999, min: 1 }),
  phaseStatus: fc.constant("in_progress"),
  pipelineId: fc.constant("pipeline"),
  pullRequestCount: fc.constant(0),
  pullRequests: fc.constant([]),
  rejectionCount: fc.nat({ max: 9 }),
  repositoryFullName: fc.constant(null),
  title: fc.string(),
  updatedAt: fc.constant("2026-09-07T10:00:00Z"),
  workspaceId: fc.constant("workspace"),
});

/** Bytes of the class attribute, as sent, of the visible status pill in each row. */
function statusClassBytes(markup: string) {
  return [...markup.matchAll(/<[a-z]+ [^>]*data-status="[^"]*"[^>]*>/g)]
    .map(([tag]) => tag.match(/ class="([^"]*)"/)?.[1] ?? "")
    .filter((classes) => classes.includes("bg-transparent"))
    .map((classes) => Buffer.byteLength(classes));
}

describe("inline session status", () => {
  // Fix: f984b163 (#1083)
  it("costs every Board card and List row at most 256 bytes of class names, whatever the session's status", () => {
    fc.assert(
      fc.property(fc.array(session, { maxLength: 3, minLength: 1 }), (sessions) => {
        for (const phaseStatus of phases) {
          for (const latestRunStatus of runs) {
            const items = sessions.map((item) => ({ ...item, latestRunStatus, phaseStatus }));
            const board = renderToStaticMarkup(
              <OverlayProvider>
                {items.map((item) => (
                  <PipelineCard
                    {...item}
                    initialNow={item.updatedAt}
                    key={item.id}
                    pullRequestsJson="[]"
                    workspaceSlug="acme"
                  />
                ))}
              </OverlayProvider>,
            );
            const list = renderToStaticMarkup(
              <OverlayProvider>
                {items.map((item) => (
                  <SessionLedgerRow
                    initialNow={item.updatedAt}
                    key={item.id}
                    scope="all"
                    session={item}
                    workspaceSlug="acme"
                  />
                ))}
              </OverlayProvider>,
            );
            for (const markup of [board, list]) {
              const bytes = statusClassBytes(markup);
              expect(bytes).toHaveLength(items.length);
              expect(Math.max(...bytes)).toBeLessThanOrEqual(256);
            }
          }
        }
      }),
      { numRuns: 10 },
    );
  });
});
