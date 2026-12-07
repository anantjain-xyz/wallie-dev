import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  enforceRateLimit: vi.fn(),
  isDictationConfigured: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  transcribeAudio: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  enforceRateLimit: mocked.enforceRateLimit,
}));

vi.mock("@/lib/dictation/server", () => ({
  DictationTranscriptionError: class DictationTranscriptionError extends Error {
    constructor(readonly category: string) {
      super(category);
    }
  },
  isDictationConfigured: mocked.isDictationConfigured,
  transcribeAudio: mocked.transcribeAudio,
}));

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { POST } from "./route";
import type { DictationFailureCategory } from "@/lib/dictation/server";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const MEMBER_ID = "00000000-0000-4000-8000-000000000002";

function grantAccess() {
  mocked.isDictationConfigured.mockReturnValue(true);
  mocked.enforceRateLimit.mockResolvedValue({ response: null, result: { success: true } });
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    context: {
      currentMember: { id: MEMBER_ID },
      workspace: { id: WORKSPACE_ID },
    },
    ok: true,
  });
}

function makeRequest(file: File | null) {
  const formData = new FormData();
  if (file) formData.append("file", file);
  return new Request(`http://localhost/api/workspaces/${WORKSPACE_ID}/dictation/transcribe`, {
    body: formData,
    method: "POST",
  });
}

function makeAudioFile(options: { bytes?: number; type?: string } = {}) {
  return new File([new Uint8Array(options.bytes ?? 3)], "clip.webm", {
    type: options.type ?? "audio/webm",
  });
}

function call(request: Request) {
  return POST(request, { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) });
}

describe("POST /api/workspaces/[workspaceId]/dictation/transcribe", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns the transcript for a valid recording", async () => {
    grantAccess();
    mocked.transcribeAudio.mockResolvedValue({ text: "draft the plan" });

    const response = await call(makeRequest(makeAudioFile()));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ text: "draft the plan" });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocked.transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "audio/webm" }),
    );
    expect(mocked.enforceRateLimit).toHaveBeenCalledWith(
      "dictation",
      `${WORKSPACE_ID}:${MEMBER_ID}`,
    );
  });

  it("rejects an invalid workspace id before checking access", async () => {
    const response = await POST(makeRequest(makeAudioFile()), {
      params: Promise.resolve({ workspaceId: "not-a-uuid" }),
    });

    expect(response.status).toBe(400);
    expect(mocked.requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("propagates access failures", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      error: "Sign in first.",
      ok: false,
      status: 401,
    });

    const response = await call(makeRequest(makeAudioFile()));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Sign in first." });
  });

  it("returns 503 when dictation is not configured", async () => {
    grantAccess();
    mocked.isDictationConfigured.mockReturnValue(false);

    const response = await call(makeRequest(makeAudioFile()));

    expect(response.status).toBe(503);
    expect(mocked.enforceRateLimit).not.toHaveBeenCalled();
    expect(mocked.transcribeAudio).not.toHaveBeenCalled();
  });

  it("returns the rate-limit response before reading audio", async () => {
    grantAccess();
    mocked.enforceRateLimit.mockResolvedValue({
      response: Response.json({ error: "Rate limit exceeded." }, { status: 429 }),
      result: { success: false },
    });

    const response = await call(makeRequest(makeAudioFile()));

    expect(response.status).toBe(429);
    expect(mocked.transcribeAudio).not.toHaveBeenCalled();
  });

  const invalidCases: Array<[string, File | null]> = [
    ["missing", null],
    ["unsupported mime", makeAudioFile({ type: "video/webm" })],
    ["empty", makeAudioFile({ bytes: 0 })],
  ];
  it.each(invalidCases)("rejects %s audio with 400", async (_label, file) => {
    grantAccess();

    const response = await call(makeRequest(file));

    expect(response.status).toBe(400);
    expect(mocked.transcribeAudio).not.toHaveBeenCalled();
  });

  it("rejects oversized audio with 413", async () => {
    grantAccess();
    const file = makeAudioFile({ bytes: 4 * 1024 * 1024 + 1 });

    const response = await call(makeRequest(file));

    expect(response.status).toBe(413);
    expect(mocked.transcribeAudio).not.toHaveBeenCalled();
  });

  it("maps timeouts to 504", async () => {
    grantAccess();
    const { DictationTranscriptionError } = await import("@/lib/dictation/server");
    mocked.transcribeAudio.mockRejectedValue(new DictationTranscriptionError("timeout"));

    const response = await call(makeRequest(makeAudioFile()));

    expect(response.status).toBe(504);
  });

  it.each(["http", "network", "response"] as DictationFailureCategory[])(
    "maps %s failures to 502",
    async (category) => {
      grantAccess();
      const { DictationTranscriptionError } = await import("@/lib/dictation/server");
      mocked.transcribeAudio.mockRejectedValue(new DictationTranscriptionError(category));

      const response = await call(makeRequest(makeAudioFile()));

      expect(response.status).toBe(502);
    },
  );
});
