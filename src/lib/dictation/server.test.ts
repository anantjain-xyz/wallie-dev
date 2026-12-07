import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DictationTranscriptionError,
  isDictationConfigured,
  transcribeAudio,
} from "@/lib/dictation/server";

const baseEnv = { ...process.env };

function setEnv(overrides: Record<string, string | undefined>) {
  for (const key of ["OPENROUTER_API_KEY", "WALLIE_TRANSCRIPTION_MODEL"]) {
    delete process.env[key];
  }
  Object.assign(process.env, overrides);
}

function jsonResponse(body: unknown, init: ResponseInit = { status: 200 }) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "Content-Type": "application/json" },
  });
}

describe("dictation server", () => {
  beforeEach(() => {
    setEnv({ OPENROUTER_API_KEY: "openrouter-key" });
  });

  afterEach(() => {
    process.env = { ...baseEnv };
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("is configured only when the OpenRouter key is present", () => {
    expect(isDictationConfigured({ OPENROUTER_API_KEY: "key" })).toBe(true);
    expect(isDictationConfigured({ OPENROUTER_API_KEY: "  " })).toBe(false);
    expect(isDictationConfigured({})).toBe(false);
  });

  it("is not configured when the transcription model is not allow-listed", () => {
    expect(
      isDictationConfigured({
        OPENROUTER_API_KEY: "key",
        WALLIE_TRANSCRIPTION_MODEL: "anthropic/claude-3",
      }),
    ).toBe(false);
  });

  it("posts multipart audio to OpenRouter with the default model", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ text: "hello world" }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await transcribeAudio({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "audio/webm;codecs=opus",
    });

    expect(result).toEqual({ text: "hello world" });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "https://openrouter.ai/api/v1/audio/transcriptions",
      expect.objectContaining({
        method: "POST",
        cache: "no-store",
        headers: { Authorization: "Bearer openrouter-key" },
      }),
    );
    const body = fetchMock.mock.calls[0]![1]!.body as FormData;
    expect(body.get("model")).toBe("openai/gpt-4o-mini-transcribe");
    expect(body.get("response_format")).toBe("json");
    const file = body.get("file") as File;
    expect(file).toBeInstanceOf(Blob);
    expect(file.type).toBe("audio/webm");
    expect(file.name).toBe("dictation.webm");
  });

  it("uses a configured allow-listed model and normalizes mp4 to m4a", async () => {
    setEnv({
      OPENROUTER_API_KEY: "key-2",
      WALLIE_TRANSCRIPTION_MODEL: "openai/whisper-1",
    });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ text: "note" }));
    vi.stubGlobal("fetch", fetchMock);

    await transcribeAudio({ bytes: new Uint8Array([9]), mimeType: "audio/mp4" });

    const body = fetchMock.mock.calls[0]![1]!.body as FormData;
    expect(body.get("model")).toBe("openai/whisper-1");
    expect((body.get("file") as File).name).toBe("dictation.m4a");
  });

  it("maps an upstream error response to an http failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ error: "nope" }, { status: 500 })),
    );

    await expect(
      transcribeAudio({ bytes: new Uint8Array([1]), mimeType: "audio/webm" }),
    ).rejects.toMatchObject({ category: "http" });
  });

  it("maps a malformed response to a response failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ text: 42 })));

    await expect(
      transcribeAudio({ bytes: new Uint8Array([1]), mimeType: "audio/webm" }),
    ).rejects.toMatchObject({ category: "response" });
  });

  it("times out a stalled request after 30 seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => undefined)));

    const pending = transcribeAudio({ bytes: new Uint8Array([1]), mimeType: "audio/webm" });
    const assertion = expect(pending).rejects.toMatchObject({ category: "timeout" });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });

  it("throws a configuration failure when no key is set", async () => {
    setEnv({});

    await expect(
      transcribeAudio({ bytes: new Uint8Array([1]), mimeType: "audio/webm" }),
    ).rejects.toBeInstanceOf(DictationTranscriptionError);
  });

  it("logs only metadata, never audio bytes or the transcript", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ text: "secret words" })));

    await transcribeAudio({ bytes: new Uint8Array([1, 2, 3]), mimeType: "audio/webm" });

    expect(info).toHaveBeenCalledWith(
      "[dictation]",
      expect.objectContaining({
        outcome: "transcribed",
        audioBytes: 3,
        model: "openai/gpt-4o-mini-transcribe",
      }),
    );
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain("secret words");
    expect(logged).not.toContain("openrouter-key");
  });
});
