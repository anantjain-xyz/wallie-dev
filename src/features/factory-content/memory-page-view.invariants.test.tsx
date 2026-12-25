// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";

import { MemoryPageView } from "./memory-page-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

type Props = ComponentProps<typeof MemoryPageView>;
type Detail = NonNullable<NonNullable<Props["data"]>["detail"]>;
type Revision = NonNullable<Detail["revision"]>;

const id = (n: number) => `58200000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const memoryId = id(3);
const [oldId, currentId, pendingId, decisionId] = [id(4), id(5), id(6), id(7)];
const asOf = "2026-11-25T00:00:00.000Z";
const instant = "2026-11-01T00:00:00Z";
const revision = (revisionId: string, expires_at: string | null): Revision => ({
  content_sha256: "a".repeat(64),
  created_at: instant,
  expires_at,
  id: revisionId,
  revision_number: 1,
  supersedes_revision_id: null,
});
const detail: Detail = {
  actorNames: {},
  body: "Use the checklist.",
  decisions: [],
  eligibility: "eligible",
  history: [],
  imported: null,
  memory: {
    created_at: instant,
    current_approval_id: null,
    current_revision_id: null,
    forgotten_at: null,
    id: memoryId,
    pending_revision_id: null,
    source_artifact_id: id(8),
    source_artifact_version: 1,
    source_attempt_count: 1,
    source_commit_sha: "a".repeat(40),
    source_content_sha256: "a".repeat(64),
    source_run_id: id(9),
    source_session_id: id(10),
    title: "Release checklist",
  },
  nextRevision: undefined,
  readPlaces: null,
  requestedDecision: null,
  revision: null,
  sourceArtifactStage: null,
  sourceSessionNumber: null,
};

function show(values: Partial<Detail>, query: Props["query"], archived = false) {
  render(
    <MemoryPageView
      data={{ asOf, detail: { ...detail, ...values }, list: null }}
      query={query}
      scope={{
        factory: {
          id: id(2),
          isDefault: true,
          name: "Atlas",
          status: archived ? "archived" : "active",
        },
        workspaceId: id(1),
        workspaceSlug: "atlas",
      }}
    />,
  );
}

const shows = (name: string) => Boolean(screen.queryByRole("button", { name }));

setUpOverlayDom();

describe("Memory note page", () => {
  const live = {
    current: { current_revision_id: currentId, pending_revision_id: null },
    none: { current_revision_id: null, pending_revision_id: null },
    pending: { current_revision_id: null, pending_revision_id: pendingId },
    "pending beside current": { current_revision_id: currentId, pending_revision_id: pendingId },
  };
  const visit = fc.record({
    archived: fc.oneof({ arbitrary: fc.constant(false), weight: 5 }, fc.constant(true)),
    before: fc.oneof({ arbitrary: fc.constant(undefined), weight: 4 }, fc.constant(3)),
    decision: fc.oneof({ arbitrary: fc.constant(undefined), weight: 2 }, fc.constant(decisionId)),
    forgotten: fc.oneof({ arbitrary: fc.constant(false), weight: 5 }, fc.constant(true)),
    state: fc.constantFrom(...(Object.keys(live) as (keyof typeof live)[])),
    viewed: fc.constantFrom("default", "old", "current", "pending", "missing"),
  });

  // Fix: 9d9dd25e (#835)
  it("offers approve, edit and forget only on the live revision, never on an older one, a decision or a closed record", () => {
    fc.assert(
      fc.property(visit, (visit) => {
        const { archived, before, decision, forgotten, state, viewed } = visit;
        const memory = forgotten ? live.none : live[state];
        const liveId = memory.pending_revision_id ?? memory.current_revision_id;
        const asked = { current: currentId, default: undefined, missing: id(99), old: oldId };
        const requested = viewed === "pending" ? pendingId : asked[viewed as keyof typeof asked];
        // Like the loader: an unasked-for view opens the live revision, else the latest one.
        const shown = viewed === "missing" ? null : (requested ?? liveId ?? oldId);
        try {
          show(
            {
              body: forgotten ? null : detail.body,
              memory: { ...detail.memory, ...memory, forgotten_at: forgotten ? instant : null },
              revision: shown ? revision(shown, null) : null,
            },
            { before, decision, memory: memoryId, revision: requested },
            archived,
          );
          const open = !archived && !forgotten && !decision && shown !== null;
          const manageable = open && (liveId ? shown === liveId : !requested && !before);
          expect(shows("Edit note")).toBe(manageable);
          expect(shows("Forget memory")).toBe(manageable);
          const reviewable = manageable && shown === memory.pending_revision_id;
          expect(shows("Approve revision")).toBe(reviewable);
          expect(shows("Reject revision")).toBe(reviewable);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 200 },
    );
  }, 20_000);

  // Fix: 9d9dd25e (#835)
  it("starts an edit from the live revision's note and expiry, and from an empty form when no revision is live", () => {
    const years = fc.option(fc.integer({ max: 2090, min: 2030 }));
    const state = fc.constantFrom(...(Object.keys(live) as (keyof typeof live)[]));
    fc.assert(
      fc.property(state, fc.stringMatching(/^[a-z]{1,20}$/), years, (state, body, year) => {
        const liveId = live[state].pending_revision_id ?? live[state].current_revision_id;
        const expiresAt = year === null ? null : `${year}-06-15T12:00:00Z`;
        try {
          show(
            {
              body,
              memory: { ...detail.memory, ...live[state] },
              revision: revision(liveId ?? oldId, expiresAt),
            },
            { memory: memoryId },
          );
          fireEvent.click(screen.getByRole("button", { name: "Edit note" }));
          const text = screen.getByLabelText<HTMLTextAreaElement>("Memory note").value;
          const expiry = screen.getByLabelText<HTMLInputElement>("Expiry (optional)").value;
          expect(text).toBe(liveId ? body : "");
          expect(expiry.slice(0, 7)).toBe(liveId && year !== null ? `${year}-06` : "");
        } finally {
          cleanup();
        }
      }),
      { numRuns: 80 },
    );
  }, 20_000);

  // Fix: 9d9dd25e (#835)
  it("lets a pending revision be approved only with a note and an expiry still ahead, and always be rejected", () => {
    const now = Date.parse(asOf);
    const expiry = fc.oneof(
      fc.constant(null),
      fc
        .oneof(fc.integer({ max: 3, min: -3 }), fc.integer({ max: 1e10, min: -1e10 }))
        .map((offset) => new Date(now + offset).toISOString()),
    );
    const body = fc.oneof(
      { arbitrary: fc.string({ minLength: 1 }), weight: 3 },
      { arbitrary: fc.constant(null), weight: 1 },
    );
    fc.assert(
      fc.property(expiry, body, (expiresAt, body) => {
        try {
          show(
            {
              body,
              memory: { ...detail.memory, ...live.pending },
              revision: revision(pendingId, expiresAt),
            },
            { memory: memoryId },
          );
          const usable = body !== null && (expiresAt === null || Date.parse(expiresAt) > now);
          const enabled = (name: string) =>
            !screen.getByRole<HTMLButtonElement>("button", { name }).disabled;
          expect(enabled("Approve revision")).toBe(usable);
          expect(enabled("Reject revision")).toBe(true);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 80 },
    );
  }, 20_000);
});
