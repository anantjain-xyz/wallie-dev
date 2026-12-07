// @vitest-environment jsdom

import { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DictationAvailabilityProvider } from "@/components/dictation/dictation-availability-context";
import { Dialog } from "@/components/ui/dialog";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionFeedbackSheet } from "@/features/sessions/detail/session-feedback-sheet";

class FakeMediaRecorder {
  static isTypeSupported = vi.fn(() => true);
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    readonly stream: { getTracks: () => Array<{ stop: () => void }> },
    options?: MediaRecorderOptions,
  ) {
    if (options?.mimeType) this.mimeType = options.mimeType;
  }

  start() {
    this.state = "recording";
  }

  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

const workspaceId = "00000000-0000-4000-8000-000000000001";
const getUserMedia = vi.fn();
const trackStop = vi.fn();

function Harness({
  enabled = true,
  onSubmit = vi.fn(),
}: {
  enabled?: boolean;
  onSubmit?: () => void;
}) {
  const [feedbackDraft, setFeedbackDraft] = useState("");
  const feedbackRef = useRef<HTMLTextAreaElement>(null);
  const feedbackTitleRef = useRef<HTMLSpanElement>(null);

  return (
    <OverlayProvider>
      <Dialog open>
        <DictationAvailabilityProvider enabled={enabled} workspaceId={workspaceId}>
          <SessionFeedbackSheet
            artifactChanged={false}
            commentsChanged={false}
            displayedError={null}
            exactReviewClosed={false}
            feedbackDraft={feedbackDraft}
            feedbackMax={4_000}
            feedbackRef={feedbackRef}
            feedbackTitleRef={feedbackTitleRef}
            feedbackVersion={null}
            onClose={vi.fn()}
            onDraftChange={setFeedbackDraft}
            onLoadMore={vi.fn()}
            onPreview={vi.fn()}
            onReloadComments={vi.fn()}
            onRestoreFocus={vi.fn()}
            onSubmit={onSubmit}
            onToggleThread={vi.fn()}
            phaseActionBusy={false}
            phaseActionPending={null}
            previewLoading={false}
            previewText={null}
            replaysUnconfirmed={false}
            reviewError={null}
            reviewLoading={false}
            reviewSnapshot={null}
            reviewUnavailable={false}
            selectedThreadIds={[]}
            selectionNotice={null}
            stageName="Plan"
            submitShortcutHint={null}
            threadMax={20}
          />
        </DictationAvailabilityProvider>
      </Dialog>
    </OverlayProvider>
  );
}

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

describe("SessionFeedbackSheet dictation", () => {
  beforeEach(() => {
    getUserMedia.mockResolvedValue({ getTracks: () => [{ stop: trackStop }] });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    document.body.removeAttribute("data-scroll-locked");
    document.body.removeAttribute("style");
  });

  it("shows the Dictate control for the feedback textarea", async () => {
    render(<Harness />);
    expect(await screen.findByRole("button", { name: /Dictate/i })).toBeInTheDocument();
  });

  it("keeps Dictate inside the docked right sidebar on wide viewports", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        matches: query === "(min-width: 48rem)",
        media: query,
        removeEventListener: vi.fn(),
      })),
    );
    render(<Harness />);

    const drawer = await screen.findByRole("dialog", { name: /Request changes/ });
    expect(drawer).toHaveAttribute("data-wallie-docked-drawer");
    expect(drawer).not.toHaveClass("ui-dialog-sheet");
    expect(within(drawer).getByRole("button", { name: /Dictate/i })).toBeVisible();
  });

  it("hides the Dictate control when disabled", async () => {
    render(<Harness enabled={false} />);
    expect(await screen.findByLabelText("Feedback for Wallie")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Dictate/i })).not.toBeInTheDocument();
  });

  it("inserts the transcript and updates the character counter", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ text: "make it clearer" })));
    render(<Harness />);

    fireEvent.click(await screen.findByRole("button", { name: /Dictate/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));

    await waitFor(() =>
      expect(screen.getByLabelText("Feedback for Wallie")).toHaveValue("make it clearer"),
    );
    expect(screen.getByText(/^15\/4000/)).toBeInTheDocument();
  });

  it("blocks queueing a rerun while the transcript is in flight", async () => {
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => undefined)));
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);

    fireEvent.change(await screen.findByLabelText("Feedback for Wallie"), {
      target: { value: "Existing note" },
    });
    const queue = screen.getByRole("button", { name: /Queue rerun/i });
    expect(queue).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /Dictate/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));

    await screen.findByText("Transcribing…");
    expect(screen.getByRole("button", { name: /Queue rerun/i })).toBeDisabled();
  });
});
