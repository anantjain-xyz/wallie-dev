// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { useToast, type ToastInput } from "@/components/ui/toast";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const words = fc.stringMatching(/^[A-Z][a-z]{1,9}( [a-z]{1,9}){0,3}$/);
const label = fc.oneof(
  fc.constantFrom("Retry", "View", "Undo", "Open session", "Refresh", "Restore draft"),
  words,
);

// Fix: a38e7ac1 (#924)
it("announces every toast action by its own label unless the caller gives other words", () => {
  let push: (toast: ToastInput) => number;
  function Launcher() {
    push = useToast().pushToast;
    return null;
  }
  fc.assert(
    fc.property(
      words,
      label,
      fc.option(words, { freq: 1, nil: undefined }),
      fc.constantFrom("assertive", "polite", undefined),
      (title, name, altText, priority) => {
        render(
          <OverlayProvider>
            <Launcher />
          </OverlayProvider>,
        );
        act(() => void push({ action: { altText, label: name, onClick() {} }, priority, title }));
        // The announcer fills its live region a couple of frames after the toast appears.
        act(() => vi.advanceTimersByTime(100));
        const announced = [...document.querySelectorAll('[role="status"]')]
          .map((region) => region.textContent)
          .filter(Boolean);
        expect(announced).toEqual([`Notification ${title}${altText ?? name}`]);
        cleanup();
      },
    ),
    { numRuns: 30 },
  );
});
