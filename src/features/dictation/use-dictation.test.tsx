// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDictation } from "@/features/dictation/use-dictation";

class FakeMediaRecorder {
  static isTypeSupported = vi.fn(() => true);
  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    readonly stream: { getTracks: () => Array<{ stop: () => void }> },
    options?: MediaRecorderOptions,
  ) {
    this.mimeType = options?.mimeType ?? "audio/webm";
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

const trackStop = vi.fn();
const getUserMedia = vi.fn();

function installBrowser() {
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop: trackStop }] });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
}

describe("useDictation", () => {
  beforeEach(() => {
    installBrowser();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    trackStop.mockClear();
    getUserMedia.mockReset();
  });

  it("reports unsupported when MediaRecorder is unavailable", () => {
    vi.stubGlobal("MediaRecorder", undefined);
    const { result } = renderHook(() =>
      useDictation({ onTranscript: vi.fn(), workspaceId: "ws-1" }),
    );
    expect(result.current.supported).toBe(false);
  });

  it("records, then transcribes on stop", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ text: "draft the plan" })));
    const onTranscript = vi.fn();
    const { result } = renderHook(() => useDictation({ onTranscript, workspaceId: "ws-1" }));

    act(() => {
      result.current.start();
    });
    await waitFor(() => expect(result.current.state).toBe("recording"));

    act(() => {
      result.current.stop();
    });
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("draft the plan"));

    expect(fetch).toHaveBeenCalledWith(
      "/api/workspaces/ws-1/dictation/transcribe",
      expect.objectContaining({ method: "POST" }),
    );
    expect(trackStop).toHaveBeenCalled();
  });

  it("keeps the elapsed timer while recording", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() =>
      useDictation({ onTranscript: vi.fn(), workspaceId: "ws-1" }),
    );

    act(() => {
      result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.state).toBe("recording");

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(result.current.elapsedSeconds).toBe(2);
  });

  it("cancels without uploading and releases the microphone", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() =>
      useDictation({ onTranscript: vi.fn(), workspaceId: "ws-1" }),
    );

    act(() => {
      result.current.start();
    });
    await waitFor(() => expect(result.current.state).toBe("recording"));

    act(() => {
      result.current.cancel();
    });

    expect(result.current.state).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(trackStop).toHaveBeenCalled();
  });

  it("surfaces a microphone permission error", async () => {
    getUserMedia.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    const { result } = renderHook(() =>
      useDictation({ onTranscript: vi.fn(), workspaceId: "ws-1" }),
    );

    act(() => {
      result.current.start();
    });

    await waitFor(() => expect(result.current.error).toMatch(/Microphone access was denied/));
    expect(result.current.state).toBe("idle");
  });

  it("surfaces a server error without clearing the draft", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ error: "Try later." }, { status: 502 })),
    );
    const onTranscript = vi.fn();
    const { result } = renderHook(() => useDictation({ onTranscript, workspaceId: "ws-1" }));

    act(() => {
      result.current.start();
    });
    await waitFor(() => expect(result.current.state).toBe("recording"));
    act(() => {
      result.current.stop();
    });

    await waitFor(() => expect(result.current.error).toBe("Try later."));
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("auto-stops and transcribes at the configured limit", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ text: "long note" })));
    const onTranscript = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ maxDurationMs: 40, onTranscript, workspaceId: "ws-1" }),
    );

    act(() => {
      result.current.start();
    });

    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("long note"), {
      timeout: 2_000,
    });
    expect(fetch).toHaveBeenCalled();
  });

  it("stops the microphone when unmounted", async () => {
    const { result, unmount } = renderHook(() =>
      useDictation({ onTranscript: vi.fn(), workspaceId: "ws-1" }),
    );

    act(() => {
      result.current.start();
    });
    await waitFor(() => expect(result.current.state).toBe("recording"));

    unmount();
    expect(trackStop).toHaveBeenCalled();
  });
});
