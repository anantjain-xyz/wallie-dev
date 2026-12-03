// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveRunDuration } from "./run-live-duration";

describe("LiveRunDuration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-14T21:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("starts from the server time and keeps advancing on the client clock", () => {
    render(
      <p data-testid="duration">
        <LiveRunDuration
          initialNow="2026-11-14T21:00:00.000Z"
          startedAt="2026-11-14T20:55:00.000Z"
          style="short"
        />
      </p>,
    );
    expect(screen.getByTestId("duration").textContent).toBe("5m");
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(screen.getByTestId("duration").textContent).toBe("15m");
  });
});
