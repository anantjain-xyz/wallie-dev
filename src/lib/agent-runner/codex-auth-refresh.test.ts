import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";

import { CodexRunner } from "./codex";
import { harnessPath } from "./test-helpers";

const auth = (suffix: string, lastRefresh?: string) =>
  JSON.stringify({
    auth_mode: "chatgpt",
    ...(lastRefresh ? { last_refresh: lastRefresh } : {}),
    tokens: {
      access_token: `access-token-value-${suffix}`,
      refresh_token: `refresh-token-value-${suffix}`,
    },
  });
const ROTATED = auth("rotated", "2026-12-01T00:00:00.000Z");
const USAGE = `{"type":"result","summary":"done","usage":{"input_tokens":1,"output_tokens":1}}\n`;

/** The CLI rewrites auth.json, writes `stderr`, then reports usage and exits. */
function fixture({ authFile = ROTATED, stderr = "" } = {}) {
  const sandbox = new FakeSandbox();
  sandbox.scriptExec(
    (call) => call.args[1]?.includes("codex 'exec'") ?? false,
    () => {
      sandbox.files.set(harnessPath(sandbox, "codex/auth.json"), {
        data: Buffer.from(authFile),
        mode: 0o600,
      });
      return [
        ...(stderr ? [{ data: stderr, stream: "stderr" as const }] : []),
        { data: USAGE, stream: "stdout" as const },
      ];
    },
  );
  const credential = {
    authCacheLastRefresh: null,
    credentialGeneration: "22222222-2222-4222-8222-222222222222",
    credentialVersion: 8,
    expiresAt: null,
    reconnectReason: null,
    reconnectRequired: false,
    secret: auth("saved"),
    type: "chatgpt_auth_json" as const,
    userId: "user-1",
  };
  const store = {
    loadChatGptAuth: vi.fn().mockResolvedValue(credential),
    markChatGptAuthReconnectRequired: vi.fn(),
    persistChatGptAuthJson: vi.fn().mockResolvedValue(true),
  };
  const runner = new CodexRunner({ chatGptAuthStore: store, credential });
  /** Consume the run as the processor does: an exhausted budget throws at the usage event. */
  const run = async (onUsage?: () => void) => {
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" })) {
      if (event.type === "usage") onUsage?.();
    }
  };
  return { run, sandbox, store };
}

const exhaustBudget = () => {
  throw new Error("Execution budget exhausted.");
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ChatGPT auth refreshed during a Codex run", () => {
  it("is saved once when the run finishes", async () => {
    const { run, store } = fixture();
    await run();
    expect(store.persistChatGptAuthJson).toHaveBeenCalledTimes(1);
  });

  it("is saved when the run is cut short", async () => {
    const { run, store } = fixture();
    await expect(run(exhaustBudget)).rejects.toThrow("Execution budget exhausted.");
    expect(store.persistChatGptAuthJson).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        authJson: ROTATED,
        previousCredentialGeneration: "22222222-2222-4222-8222-222222222222",
        previousCredentialVersion: 8,
      }),
    );
  });

  it("is not saved when the interrupted run already reported an authentication failure", async () => {
    const { run, store } = fixture({ stderr: "401 unauthorized\n" });
    await expect(run(exhaustBudget)).rejects.toThrow("Execution budget exhausted.");
    expect(store.persistChatGptAuthJson).not.toHaveBeenCalled();
    expect(store.markChatGptAuthReconnectRequired).not.toHaveBeenCalled();
  });

  it("keeps the reason a run stopped when auth.json is half written, without logging it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { run, store } = fixture({ authFile: ROTATED.slice(0, -20) });
    await expect(run(exhaustBudget)).rejects.toThrow("Execution budget exhausted.");
    expect(store.persistChatGptAuthJson).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("token-value");
  });

  it("keeps the reason a run stopped when saving fails, without a second attempt", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { run, store } = fixture();
    store.persistChatGptAuthJson.mockRejectedValue(new Error("database unavailable"));
    await expect(run(exhaustBudget)).rejects.toThrow("Execution budget exhausted.");
    expect(store.persistChatGptAuthJson).toHaveBeenCalledOnce();

    const finished = fixture();
    finished.store.persistChatGptAuthJson.mockRejectedValue(new Error("database unavailable"));
    await expect(finished.run()).rejects.toThrow("database unavailable");
    expect(finished.store.persistChatGptAuthJson).toHaveBeenCalledOnce();
  });

  it("does not hold up the cutoff snapshot when the sandbox stops answering", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { run, sandbox, store } = fixture();
    let stopped: unknown;
    const closing = run(() => {
      vi.useFakeTimers();
      vi.spyOn(sandbox, "readFile").mockImplementation(() => new Promise(() => {}));
      exhaustBudget();
    }).catch((error: unknown) => (stopped = error));
    // Reach the hanging read before advancing; the processor waits 15 seconds for the close.
    await vi.waitFor(() => expect(sandbox.readFile).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(5_000);
    await closing;
    expect(stopped).toMatchObject({ message: "Execution budget exhausted." });
    expect(store.persistChatGptAuthJson).not.toHaveBeenCalled();
  });
});
