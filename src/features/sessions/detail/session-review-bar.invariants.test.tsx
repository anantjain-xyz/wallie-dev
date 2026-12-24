// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import {
  createClassStyler,
  lengthInRem,
  type Styles,
} from "@/components/ui/compiled-classes.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import { formatDeliveryBlocker } from "./review-evidence-presentation";
import { SessionReviewBar } from "./session-review-bar";
import type { ApprovalReview, ApprovalReviewDelivery } from "./use-approval-review";

vi.mock("@/lib/supabase/public-config-provider", () => ({ useSupabasePublicConfig: () => null }));

type BarProps = ComponentProps<typeof SessionReviewBar>;

const reviewArtifact = { artifactId: "artifact-1", stageId: "stage-1", version: 1 };
const sessionId = "session-1";
const loaded = (value: Partial<ApprovalReview> | null, error: string | null = null) => ({
  confirmedRevision: value ? (value.reviewRevision ?? 0) : null,
  error,
  refresh: async () => {},
  value: value && { blockingCount: 0, reviewRevision: 0, ...value },
});

const bar = (overrides: Partial<BarProps> = {}) => (
  <OverlayProvider>
    <SessionReviewBar
      approvalReview={loaded({})}
      approveLabel="Approve stage"
      mode={{ canApprove: true, kind: "reviewable" }}
      onApprove={() => {}}
      onReject={async () => "accepted"}
      phaseActionPending={null}
      reviewArtifact={reviewArtifact}
      {...overrides}
    />
  </OverlayProvider>
);

const requestChanges = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Request changes" });
const approve = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: /^(Approve stage|Approving…)$/ });
const note = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Feedback for Wallie" });
/** Lets every already-resolved response settle inside React's act. */
const settle = (event: () => void) =>
  act(async () => {
    event();
    for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
  });

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;

beforeAll(async () => {
  styleOf = await createClassStyler();
  // The form is a lazy chunk; load it once so later runs open it synchronously.
  render(bar());
  fireEvent.click(requestChanges());
  await screen.findByRole("textbox", { name: "Feedback for Wallie" });
  cleanup();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("review decision availability", () => {
  const deliveryStates = ["unknown", "checking", "blocked", "ready", "merged", "closed"] as const;
  const delivery = fc.option(
    fc.record({
      blockers: fc.constant<ApprovalReviewDelivery["blockers"]>([]),
      required: fc.boolean(),
      state: fc.oneof(fc.constant("ready" as const), fc.constantFrom(...deliveryStates)),
    }),
  );

  // Fix: c3dc1f27 (#873)
  it("enables a decision only for a verified artifact with no action running, and Approve only once a loaded review has no blocker", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.constantFrom(null, null, "approve", "reject"),
        fc.option(fc.record({ blockingCount: fc.constantFrom(0, 0, 1, 3), delivery }), { freq: 5 }),
        (verified, phaseActionPending, value) => {
          cleanup();
          render(
            bar({
              approvalReview: loaded(value),
              phaseActionPending,
              reviewArtifact: verified ? reviewArtifact : null,
              sessionId,
            }),
          );
          const actionable = verified && phaseActionPending === null;
          const unblocked =
            value !== null &&
            value.blockingCount === 0 &&
            (!value.delivery?.required || value.delivery.state === "ready");
          expect(requestChanges().disabled).toBe(!actionable);
          expect(approve().disabled).toBe(!(actionable && unblocked));
        },
      ),
      { numRuns: 120 },
    );
  });

  // Fix: c3dc1f27 (#873)
  it("names the first delivery blocker that is not the artifact's own blocking feedback", () => {
    const codes = [
      "artifact_blocking_feedback_open",
      "github_changes_requested",
      "github_pr_draft",
      "github_merge_conflict",
    ];
    fc.assert(
      fc.property(
        fc.shuffledSubarray(codes, { minLength: 1 }),
        fc.constantFrom<ApprovalReviewDelivery["state"]>("blocked", "unknown"),
        (ordered, state) => {
          cleanup();
          const blockers = ordered.map((code) => ({ code }));
          render(
            bar({
              approvalReview: loaded({ delivery: { blockers, required: true, state } }),
              sessionId,
            }),
          );
          const shown = screen.getByText(/^GitHub delivery readiness:/).textContent!;
          const active = ordered.find((code) => code !== codes[0]);
          for (const code of codes)
            expect(shown.includes(formatDeliveryBlocker({ code })), `${code} in ${shown}`).toBe(
              code === active,
            );
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 48ceefd1 (#881)
  it("offers the decisions of an exact review link only while the loaded review is that revision", () => {
    const revision = fc.nat({ max: 3 });
    fc.assert(
      fc.property(
        revision,
        fc.option(revision, { freq: 6 }),
        fc.option(fc.constant(sessionId)),
        (exactReviewRevision, current, session) => {
          cleanup();
          render(
            bar({
              approvalReview: loaded(current === null ? null : { reviewRevision: current }),
              exactReviewRevision,
              sessionId: session ?? undefined,
            }),
          );
          const open = current === exactReviewRevision;
          expect(requestChanges().disabled).toBe(!open);
          expect(approve().disabled).toBe(!open);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("review decision layout", () => {
  // Fix: 7580ee7b (#1099)
  it("shows the same rows around the decisions while the artifact or its comments load as once they have loaded", () => {
    const isVisible = (element: Element) => !element.classList.contains("sr-only");
    const visibleRows = () => {
      const group = requestChanges().parentElement!;
      const actions = group.parentElement!;
      const section = actions.parentElement!;
      expect(section.tagName).toBe("SECTION");
      return [section, actions].map((parent) =>
        [...parent.children]
          .filter(isVisible)
          .map((row) => `${row.tagName}.${row.getAttribute("class")}`),
      );
    };
    for (const canApprove of [true, false]) {
      for (const approveDescription of [undefined, "Approval queues Build."]) {
        const props = {
          approveDescription,
          mode: { canApprove, kind: "reviewable" },
          sessionId,
        } as const;
        const settled = render(bar(props));
        const rows = visibleRows();
        settled.unmount();
        for (const artifact of [null, reviewArtifact]) {
          for (const review of [null, {}]) {
            const { unmount } = render(
              bar({ ...props, approvalReview: loaded(review), reviewArtifact: artifact }),
            );
            const state = JSON.stringify({ approveDescription, artifact, canApprove, review });
            expect(visibleRows(), state).toEqual(rows);
            const loading = !artifact || (canApprove && !review);
            expect(screen.queryAllByText(/^Checking /).length, state).toBe(loading ? 1 : 0);
            unmount();
          }
        }
      }
    }
  });

  // Fix: b17cb111 (#420)
  it("keeps every review-bar button at least 44px tall below sm", () => {
    fc.assert(
      fc.property(
        fc.integer({ max: 39, min: 18 }),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom({}, { blockingCount: 2 }, null),
        (widthRem, coarsePointer, canApprove, review) => {
          cleanup();
          const { container } = render(
            bar({
              approvalReview: loaded(review, review ? null : "Couldn’t load."),
              mode: { canApprove, kind: "reviewable" },
              sessionId,
            }),
          );
          const buttons = [...container.querySelectorAll("section button")];
          expect(buttons).toContain(requestChanges());
          for (const button of buttons) {
            const style = styleOf(button.className, { coarsePointer, widthRem });
            expect(lengthInRem(style["min-height"]), button.textContent!).toBeGreaterThanOrEqual(
              2.75,
            );
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  // Fix: e624ff5e (#1100)
  it("never sizes Approve or Request changes from a zero flex basis that may shrink below its content, from sm up", () => {
    /** The resolved flex-basis of a flex item, reading the `flex` shorthand. */
    const basis = (style: Styles) => {
      if (style["flex-basis"]) return style["flex-basis"];
      const parts = (style.flex ?? "auto").split(/\s+/);
      if (parts.length === 1) return Number.isFinite(Number(parts[0])) ? "0%" : "auto";
      return parts.find((part, index) => index > 0 && !/^\d+$/.test(part)) ?? "0%";
    };
    fc.assert(
      fc.property(
        fc.constantFrom("Approve", "Approve and merge"),
        fc.boolean(),
        fc.constantFrom<BarProps["phaseActionPending"]>(null, "approve", "reject"),
        fc.integer({ max: 120, min: 40 }),
        (approveText, hints, phaseActionPending, widthRem) => {
          cleanup();
          const ui = bar({ approveText, phaseActionPending, sessionId });
          render(hints ? <WorkspaceShortcutsProvider>{ui}</WorkspaceShortcutsProvider> : ui);
          expect(approve().hasAttribute("aria-keyshortcuts")).toBe(phaseActionPending === null);
          for (const button of [approve(), requestChanges()]) {
            const style = styleOf(button.className, { coarsePointer: false, widthRem });
            const collapses =
              lengthInRem(style["min-width"]) === 0 && /^0(px|%)?$/.test(basis(style));
            expect(collapses, button.textContent!).toBe(false);
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("request changes form", () => {
  // Fix: b17cb111 (#420)
  it("marks the feedback field invalid exactly when an error shows, and describes it with that error or the counter", async () => {
    const limit = 4_000;
    const draft = fc.oneof(
      fc.stringMatching(/^[ \n\t]{0,4}$/),
      fc.string({ maxLength: 20 }),
      fc
        .tuple(fc.constantFrom("x", "😀"), fc.integer({ max: 2, min: -2 }))
        .map(([character, delta]) => character.repeat(limit + delta)),
    );
    await fc.assert(
      fc.asyncProperty(
        draft,
        fc.option(fc.constant("The rerun was refused.")),
        async (text, requestError) => {
          cleanup();
          const onReject = vi.fn(async () => "rejected" as const);
          render(bar({ onReject, requestError }));
          fireEvent.click(requestChanges());
          const expectField = (error: RegExp | null) => {
            const ids = note().getAttribute("aria-describedby")!.split(/\s+/);
            const described = ids.map((id) => document.getElementById(id));
            expect(described).not.toContain(null);
            const alerts = screen.queryAllByRole("alert").filter((alert) => alert.textContent);
            expect(note().getAttribute("aria-invalid")).toBe(String(error !== null));
            if (error) {
              expect(alerts).toHaveLength(1);
              expect(alerts[0]!.textContent).toMatch(error);
              expect(described).toContain(alerts[0]);
            } else {
              expect(alerts).toHaveLength(0);
              expect(described[0]!.textContent).toMatch(/\d+\/4000/);
            }
          };
          const server = requestError ? /refused/ : null;
          fireEvent.change(note(), { target: { value: text } });
          expectField(server);
          await settle(() => fireEvent.click(screen.getByRole("button", { name: "Queue rerun" })));
          const length = [...text.trim()].length;
          const invalid = length === 0 ? /required/ : length > limit ? /4,000 characters/ : null;
          expect(onReject).toHaveBeenCalledTimes(invalid ? 0 : 1);
          expectField(server ?? invalid);
        },
      ),
      { numRuns: 30 },
    );
  });

  // Fix: 48ceefd1 (#881)
  it("never moves the modal feedback sheet to another review revision by itself, or to an older one at all, and says when the review differs", async () => {
    const step = fc.record({
      accept: fc.constantFrom(true, true, false),
      revision: fc.nat({ max: 5 }),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: 5 }),
        fc.array(step, { maxLength: 5, minLength: 2 }),
        async (first, steps) => {
          cleanup();
          let revision = first;
          vi.stubGlobal("fetch", async () =>
            Response.json({
              mappings: {},
              nextCursor: null,
              reviewRevision: revision,
              submittedThreadRevisions: {},
              threads: [
                {
                  anchor: { quote: `revision ${revision}` },
                  artifact_id: "artifact-1",
                  artifact_version: 1,
                  author_label: "Reviewer",
                  id: `thread-${revision}`,
                  kind: "discussion",
                  revision: 1,
                  status: "open",
                },
              ],
            }),
          );
          render(bar({ sessionId }));
          await settle(() => fireEvent.click(requestChanges()));
          fireEvent.change(note(), { target: { value: "My draft" } });
          // Direct selectors: role queries over the whole form are slow in jsdom.
          const dialog = screen.getByRole("dialog");
          const button = (label: RegExp) =>
            [...dialog.querySelectorAll("button")].find((node) => label.test(node.textContent!));
          const held = () => {
            const [thread, ...others] = dialog.querySelectorAll('input[type="checkbox"]');
            expect(others).toEqual([]);
            return Number(/revision (\d)$/.exec(thread!.getAttribute("aria-label")!)![1]);
          };
          expect(held()).toBe(first);
          for (const next of steps) {
            const before = held();
            const accept = next.accept ? button(/^(Review updated|Reload) comments$/) : undefined;
            const confirmsUpdate = dialog.textContent!.includes("Review changed.");
            revision = next.revision;
            await settle(() => (accept ? fireEvent.click(accept) : fireEvent.focus(window)));
            // Only the reviewer's own click, on a notice that the review changed, moves the form.
            const moves = accept && confirmsUpdate && revision >= before;
            const state = JSON.stringify({ accept: Boolean(accept), before, first, steps });
            expect(held(), state).toBe(moves ? revision : before);
            if (revision !== held()) {
              expect(dialog.querySelectorAll('[role="alert"]').length, state).toBeGreaterThan(0);
              expect(button(/Queue rerun/)!.disabled, state).toBe(true);
            }
            expect(dialog.querySelector("textarea")!.value).toBe("My draft");
          }
        },
      ),
      { numRuns: 30 },
    );
  }, 20_000);
});
