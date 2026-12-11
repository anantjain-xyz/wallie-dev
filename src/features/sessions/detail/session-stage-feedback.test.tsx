// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseLatestFeedback, SessionStageFeedback } from "./session-stage-feedback";

const now = "2026-09-04T12:00:00Z";
const props = {
  initialNow: now,
  refreshKey: "1:artifact",
  sessionId: "session",
  stageName: "Review",
  stageSlug: "review",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("stage feedback", () => {
  it("accepts only complete feedback", () => {
    expect(
      parseLatestFeedback({ latestFeedback: { createdAt: now, text: "Fix it.", version: 2 } }),
    ).toEqual({ createdAt: now, text: "Fix it.", version: 2 });
    expect(parseLatestFeedback({ latestFeedback: null })).toBeNull();
    expect(
      parseLatestFeedback({ latestFeedback: { createdAt: now, text: " ", version: 2 } }),
    ).toBeNull();
    expect(parseLatestFeedback({ artifacts: [] })).toBeNull();
    expect(parseLatestFeedback(null)).toBeNull();
  });

  it("quotes the newest feedback for the stage and refetches when a rejection lands", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        artifacts: [],
        latestFeedback: { createdAt: now, text: "Return 429 with Retry-After.", version: 2 },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<SessionStageFeedback {...props} />);
    expect(await screen.findByText("Return 429 with Retry-After.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sessions/session/artifacts?stage=review",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByText(/Feedback on Review v2/)).toBeTruthy();
    expect(screen.getByText("Return 429 with Retry-After.").tagName).toBe("BLOCKQUOTE");
    view.rerender(<SessionStageFeedback {...props} refreshKey="2:artifact" />);
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("renders nothing without feedback or when loading fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 500 })),
    );
    const view = render(<SessionStageFeedback {...props} />);
    await act(async () => {});
    expect(view.container.innerHTML).toBe("");
  });
});
