// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  CELEBRATION_MS,
  SESSION_REVIEW_DECISION_ID,
  SessionReviewHandoff,
} from "./session-review-handoff";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("jumps to the one decision without changing an exact link or its evidence hash", () => {
  const url = "/w/demo/sessions/1?artifactVersion=2&reviewRevision=7#browser-screenshot-fixture";
  window.history.replaceState(null, "", url);
  render(
    <>
      <SessionReviewHandoff title="Review Design v2" jumpLabel="Jump to decision" />
      <h3 id={SESSION_REVIEW_DECISION_ID} tabIndex={-1}>
        Stage decision
      </h3>
    </>,
  );
  const heading = screen.getByRole("heading", { name: "Stage decision" });
  const scrollIntoView = vi.fn();
  Object.assign(heading, { scrollIntoView });
  const jump = screen.getByRole("link", { name: "Jump to decision" });
  jump.focus();
  fireEvent.click(jump);
  expect(heading).toHaveFocus();
  expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest", behavior: "instant" });
  expect(window.location.href.endsWith(url)).toBe(true);
});

function wallie(container: HTMLElement) {
  const svg = container.querySelector<SVGSVGElement>("[data-wallie]");
  return { mood: svg?.dataset.wallieMood, visible: !svg?.parentElement?.hidden };
}

it("shows Wallie waiting for a decision, thinking while it is sent, and hides it otherwise", () => {
  const { container, rerender } = render(
    <SessionReviewHandoff title="Review Design v2" jumpLabel="Jump to decision" />,
  );
  expect(wallie(container)).toEqual({ mood: "review", visible: true });

  rerender(
    <SessionReviewHandoff
      title="Review Design v2"
      status="Approving…"
      jumpLabel="Jump to decision"
    />,
  );
  expect(wallie(container)).toEqual({ mood: "thinking", visible: true });

  rerender(
    <SessionReviewHandoff title="Read-only design" status="This review is no longer open." />,
  );
  expect(wallie(container).visible).toBe(false);
});

it("celebrates each confirmation once, then settles", () => {
  vi.useFakeTimers();
  try {
    const approved = (
      <SessionReviewHandoff title="Design approved" status="Build queued." confirmation="receipt" />
    );
    const { container, rerender } = render(approved);
    expect(screen.getByRole("heading", { name: "Design approved" })).toBeVisible();
    expect(screen.getByText("Build queued.")).toBeVisible();
    expect(wallie(container)).toEqual({ mood: "happy", visible: true });

    act(() => vi.advanceTimersByTime(CELEBRATION_MS));
    expect(wallie(container).mood).toBe("idle");

    rerender(<SessionReviewHandoff title="Read-only design" />);
    rerender(approved);
    expect(wallie(container).mood).toBe("idle");

    rerender(
      <SessionReviewHandoff
        title="Build approved"
        status="Session complete."
        confirmation="next"
      />,
    );
    expect(wallie(container).mood).toBe("happy");
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [{ jumpLabel: "Jump to decision" }, true],
  [{ jumpLabel: "Jump to decision", status: "Approving…" }, false],
  [{ jumpLabel: "Jump to clarification" }, false],
  [{}, false],
])("marks only a plain pending review as named by the decision bar (%j)", (props, named) => {
  const { container } = render(<SessionReviewHandoff title="Review Plan v1" {...props} />);
  expect(container.querySelector("section")?.hasAttribute("data-named-by-decision")).toBe(named);
});
