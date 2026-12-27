// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReviewReadOnlyReason } from "./comment-access";
import { InlineArtifactReview } from "./inline-artifact-review";
import type { ArtifactReviewPanelProps } from "./review-panel";

/** The permission lookup, which the review panel owns and reports to the artifact. */
const permission = vi.hoisted(() => ({
  notify: () => {},
  reason: null as ReviewReadOnlyReason | null,
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function ReviewPanel({ anchor, inline }: ArtifactReviewPanelProps) {
      const report = inline?.onReadOnlyReasonChange;
      const reason = useSyncExternalStore(
        (notify) => {
          permission.notify = notify;
          return () => {};
        },
        () => permission.reason,
      );
      useLayoutEffect(() => report?.(reason), [reason, report]);
      return <output>{anchor ? JSON.stringify(anchor) : ""}</output>;
    },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const heading = "# Goal\n\n";
const text = "Retain changes.";

describe("inline artifact review", () => {
  // Fix: fa5d7b06 (#625)
  it("lets the last selected text be commented on, whatever the order of selections, permission answer and focus", async () => {
    const select = fc
      .tuple(fc.nat({ max: text.length - 1 }), fc.integer({ max: text.length, min: 1 }))
      .map(([start, length]) => ({ end: Math.min(text.length, start + length), start }))
      .chain(({ end, start }) =>
        fc.record({
          end: fc.constant(end),
          event: fc.constantFrom("keyUp", "pointerUp", "selectionchange"),
          kind: fc.constant("select" as const),
          start: fc.constant(start),
        }),
      );
    type Select = typeof select extends fc.Arbitrary<infer T> ? T : never;
    type Steps = {
      initially: "loading" | "unavailable";
      order: (Select | { kind: "allow" })[];
    };
    const steps: fc.Arbitrary<Steps> = fc
      .tuple(
        fc.array(select, { maxLength: 2, minLength: 1 }),
        fc.oneof(fc.constant([]), fc.array(select, { maxLength: 2 })),
        fc.constantFrom("loading" as const, "unavailable" as const),
      )
      .map(([before, after, initially]) => ({
        initially,
        order: [...before, { kind: "allow" as const }, ...after],
      }));
    const reach = fc.constantFrom("keyboard" as const, "pointer" as const);
    // The last selection was made before the permission answer, in each way it can be made.
    const early = (["keyUp", "pointerUp", "selectionchange"] as const).flatMap((event) =>
      (["loading", "unavailable"] as const).flatMap((initially) =>
        (["keyboard", "pointer"] as const).map((how): [Steps, "keyboard" | "pointer"] => [
          {
            initially,
            order: [{ end: 6, event, kind: "select", start: 0 }, { kind: "allow" }],
          },
          how,
        ]),
      ),
    );

    await fc.assert(
      fc.asyncProperty(steps, reach, async ({ initially, order }, how) => {
        cleanup();
        const frames = new Map<number, FrameRequestCallback>();
        let nextFrame = 0;
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
          frames.set(++nextFrame, callback);
          return nextFrame;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
        const paint = () =>
          act(async () => {
            const due = [...frames.values()];
            frames.clear();
            for (const callback of due) callback(0);
          });
        const native = window.getSelection()!;
        const nativeSelectionChanged = async () => {
          await act(async () => void fireEvent(document, new Event("selectionchange")));
          await paint();
        };

        native.removeAllRanges();
        permission.reason = initially;
        render(
          <InlineArtifactReview
            artifactId="artifact"
            artifactVersion={1}
            commentControlHost={document.body}
            historical={false}
            sessionId="session"
            source={`${heading}${text}`}
          >
            <p>
              <span data-te={heading.length + text.length} data-ts={heading.length}>
                {text}
              </span>
            </p>
          </InlineArtifactReview>,
        );
        // Opening the panel starts the permission lookup and reports that it has no answer.
        await act(
          async () => void fireEvent.click(screen.getByRole("button", { name: "Comments" })),
        );
        await paint();

        const span = screen.getByText(text);
        let selected = "";
        for (const step of order) {
          if (step.kind === "allow") {
            await act(async () => {
              permission.reason = null;
              permission.notify();
            });
          } else {
            const range = document.createRange();
            range.setStart(span.firstChild!, step.start);
            range.setEnd(span.firstChild!, step.end);
            native.removeAllRanges();
            native.addRange(range);
            selected = text.slice(step.start, step.end);
            if (step.event === "selectionchange") await nativeSelectionChanged();
            else if (step.event === "keyUp") fireEvent.keyUp(span, { key: "ArrowRight" });
            else fireEvent.pointerUp(span);
          }
          await paint();
        }

        const action = () =>
          screen.queryByRole<HTMLButtonElement>("button", { name: "Add comment on selected text" });
        expect(action()?.disabled, `"${selected}" is not offered`).toBe(false);
        if (how === "keyboard") {
          // Moving focus to the button collapses the browser's own selection.
          await act(async () => action()!.focus());
          native.removeAllRanges();
          await nativeSelectionChanged();
          fireEvent.keyUp(document.activeElement!, { key: "Tab" });
        } else {
          // Safari does not focus a pressed button.
          fireEvent.pointerDown(action()!);
          native.removeAllRanges();
          fireEvent.pointerUp(action()!);
        }
        expect(action(), `"${selected}" was lost on the way to the button`).not.toBeNull();
        await act(async () => void fireEvent.click(action()!));
        const anchor: unknown = JSON.parse(screen.getByRole("status").textContent ?? "");
        expect(anchor).toMatchObject({ quote: selected });
      }),
      { examples: early, numRuns: 30 },
    );
  });

  // Fix: 702864cf (#615)
  it.each<[ReviewReadOnlyReason, RegExp]>([
    ["approved", /completed session/],
    ["archived", /archived/],
    ["historical_review", /linked review/],
    ["loading", /Checking/],
    ["unauthorized", /permission to comment/],
    ["unavailable", /Couldn’t check/],
  ])(
    "names %s, and only archived sessions as archived, beside the artifact",
    async (reason, topic) => {
      permission.reason = reason;
      render(
        <InlineArtifactReview
          artifactId="artifact"
          artifactVersion={1}
          commentControlHost={document.body}
          historical={false}
          initiallyOpen
          sessionId="session"
          source={text}
        >
          <p>Body</p>
        </InlineArtifactReview>,
      );
      const shown = document.body.textContent ?? "";
      expect(shown).toMatch(topic);
      expect(/archived/i.test(shown)).toBe(reason === "archived");
    },
  );
});
