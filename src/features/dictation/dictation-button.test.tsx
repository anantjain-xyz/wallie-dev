// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DictationAvailabilityProvider } from "@/components/dictation/dictation-availability-context";
import { DictationButton } from "@/features/dictation/dictation-button";
import {
  getUserMedia,
  installRecordingBrowser,
  trackStop,
} from "@/features/dictation/media-recorder.fixtures";
import { DICTATION_WAVEFORM_BAR_COUNT } from "@/features/dictation/use-dictation";

function renderButton(
  props: Partial<Parameters<typeof DictationButton>[0]> = {},
  availability = { enabled: true, workspaceId: "ws-1" },
) {
  return render(
    <DictationAvailabilityProvider {...availability}>
      <DictationButton onTranscript={vi.fn()} {...props} />
    </DictationAvailabilityProvider>,
  );
}

describe("DictationButton", () => {
  beforeEach(installRecordingBrowser);

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders nothing when dictation is disabled", () => {
    renderButton({}, { enabled: false, workspaceId: "ws-1" });
    expect(screen.queryByRole("button", { name: /Dictate/i })).not.toBeInTheDocument();
  });

  it("renders nothing when the browser cannot record", () => {
    vi.stubGlobal("MediaRecorder", undefined);
    renderButton();
    expect(screen.queryByRole("button", { name: /Dictate/i })).not.toBeInTheDocument();
  });

  it("records and transcribes into the caller", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ text: "make it snappy" })));
    const onTranscript = vi.fn();
    renderButton({ onTranscript });

    fireEvent.click(screen.getByRole("button", { name: /Dictate/i }));
    await screen.findByRole("button", { name: "Stop" });

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("make it snappy"));
  });

  it("cancels without uploading", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderButton();

    fireEvent.click(screen.getByRole("button", { name: /Dictate/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel dictation" }));

    await waitFor(() => expect(screen.getByRole("button", { name: /Dictate/i })).toBeEnabled());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(trackStop).toHaveBeenCalled();
  });

  it("renders a live waveform beside the timer while recording", async () => {
    renderButton();

    fireEvent.click(screen.getByRole("button", { name: /Dictate/i }));
    await screen.findByRole("button", { name: "Stop" });

    const waveform = document.querySelector("[data-dictation-waveform]");
    expect(waveform).toBeInTheDocument();
    expect(waveform?.querySelectorAll("[data-dictation-bar]")).toHaveLength(
      DICTATION_WAVEFORM_BAR_COUNT,
    );
  });

  it("shows a permission error inline", async () => {
    getUserMedia.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    renderButton();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Dictate/i }));
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(/Microphone access was denied/);
  });
});
