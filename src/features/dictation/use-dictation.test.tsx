// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getUserMedia,
  installRecordingBrowser,
  trackStop,
} from "@/features/dictation/media-recorder.fixtures";
import { useDictation } from "@/features/dictation/use-dictation";

describe("useDictation", () => {
  beforeEach(installRecordingBrowser);

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("drives the waveform from the microphone analyser and clears it after stop", async () => {
    const getByteFrequencyData = vi.fn((target: Uint8Array) => target.fill(200));
    const analyser = {
      connect: vi.fn(),
      fftSize: 0,
      frequencyBinCount: 64,
      getByteFrequencyData,
      smoothingTimeConstant: 0,
    };
    const context = {
      close: vi.fn().mockResolvedValue(undefined),
      createAnalyser: vi.fn(() => analyser),
      createMediaStreamSource: vi.fn(() => ({ connect: vi.fn() })),
      resume: vi.fn().mockResolvedValue(undefined),
      state: "running",
    };
    const AudioContextMock = vi.fn(function AudioContextMock() {
      return context;
    });
    vi.stubGlobal("AudioContext", AudioContextMock);
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: AudioContextMock,
    });
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ text: "a note" })));

    const { result } = renderHook(() =>
      useDictation({ onTranscript: vi.fn(), workspaceId: "ws-1" }),
    );

    act(() => {
      result.current.start();
    });
    await waitFor(() => expect(result.current.state).toBe("recording"));
    await waitFor(() => expect(getByteFrequencyData).toHaveBeenCalled());
    expect(result.current.levels.some((level) => level > 0)).toBe(true);

    act(() => {
      result.current.stop();
    });
    await waitFor(() => expect(result.current.state).toBe("idle"));
    expect(result.current.levels.every((level) => level === 0)).toBe(true);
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

  it("drops the recording when unmounted before a stopped recorder's last events", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const lastEvents = Promise.withResolvers<void>();
    vi.spyOn(MediaRecorder.prototype, "stop").mockImplementation(function (this: MediaRecorder) {
      Object.assign(this, { state: "inactive" });
      void lastEvents.promise.then(() => {
        this.ondataavailable?.({ data: new Blob(["audio"]) } as BlobEvent);
        this.onstop?.(new Event("stop"));
      });
    });
    const { result, unmount } = renderHook(() =>
      useDictation({ onTranscript: vi.fn(), workspaceId: "ws-1" }),
    );
    act(() => result.current.start());
    await waitFor(() => expect(result.current.state).toBe("recording"));
    act(() => result.current.stop());
    unmount();
    lastEvents.resolve();
    await act(async () => {});
    expect(fetch).not.toHaveBeenCalled();
  });
});
