import { describe, expect, it, vi } from "vitest";

import {
  attachDetachedSandbox,
  createDetachedSandbox,
  DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS,
  DETACHED_SANDBOX_ATTACH_TIMEOUT_MS,
  createSessionSandbox,
  createUtilitySandbox,
  findSandboxAcquisition,
  hasRecoverableSandboxSource,
  listRunningSandboxes,
  stopSandboxById,
  validateSandboxConnection,
} from "./index";
import { FakeSandbox } from "./fake";
import { getSandboxProviderContract } from "./provider-contract";
import { SandboxCheckpointRecoveryError } from "./checkout";
import { SandboxProviderDeadlineError } from "./lifecycle";
import { SANDBOX_PROVIDER_IDS, type SandboxHandle, type SandboxProviderDriver } from "./types";

describe("sandbox provider registry", () => {
  it("preserves the typed checkpoint recovery contract through provider sanitization", async () => {
    const contract = getSandboxProviderContract("e2b");
    const originalLoad = contract.driver.load;
    contract.driver.load = async () =>
      ({
        create: async () => {
          throw new SandboxCheckpointRecoveryError("sha_mismatch");
        },
      }) as unknown as SandboxProviderDriver;
    try {
      await expect(
        createSessionSandbox({
          agentProvider: "codex",
          baseBranch: "main",
          branch: "wallie/attempt",
          repoFullName: "acme/app",
          installationToken: "synthetic",
          sessionId: "s",
          connection: { provider: "e2b", revision: "test", credentials: { apiKey: "synthetic" } },
          mode: { kind: "checkpoint", ref: "refs/heads/retained", sha: "a".repeat(40) },
        }),
      ).rejects.toMatchObject({ name: "SandboxCheckpointRecoveryError", code: "sha_mismatch" });
    } finally {
      contract.driver.load = originalLoad;
    }
  });
  it("preserves checkpoint failure diagnostics through provider acquisition sanitization", async () => {
    const contract = getSandboxProviderContract("vercel");
    const originalLoad = contract.driver.load;
    contract.driver.load = async () =>
      ({
        create: async () => {
          const error = new SandboxCheckpointRecoveryError("repository_setup_failed", 128);
          error.message += " provider-secret installation-secret";
          throw error;
        },
      }) as unknown as SandboxProviderDriver;
    try {
      const error = await createSessionSandbox({
        agentProvider: "codex",
        baseBranch: "main",
        branch: "wallie/attempt",
        repoFullName: "acme/app",
        installationToken: "installation-secret",
        sessionId: "s",
        connection: {
          provider: "vercel",
          revision: "test",
          credentials: { token: "provider-secret", teamId: "team", projectId: "project" },
        },
        mode: { kind: "checkpoint", sha: "a".repeat(40) },
      }).catch((reason: unknown) => reason);
      expect(error).toMatchObject({
        name: "SandboxCheckpointRecoveryError",
        code: "repository_setup_failed",
        exitCode: 128,
      });
      expect((error as Error).message).toContain("exit 128");
      expect((error as Error).message).not.toContain("provider-secret");
      expect((error as Error).message).not.toContain("installation-secret");
    } finally {
      contract.driver.load = originalLoad;
    }
  });

  it("fails closed when the requested implementation and connection disagree", async () => {
    await expect(
      createSessionSandbox({
        agentProvider: "codex",
        baseBranch: "main",
        branch: "wallie/test",
        connection: {
          credentials: { apiKey: "e2b_secret" },
          provider: "e2b",
          revision: "revision-1",
        },
        implementation: "vercel",
        installationToken: "github_secret",
        repoFullName: "acme/app",
        sessionId: "session-1",
      }),
    ).rejects.toThrow(/does not match the e2b workspace connection/);
  });

  it("returns an E2B validation deadline as a failed connection result", async () => {
    vi.useFakeTimers();
    const contract = getSandboxProviderContract("e2b");
    const originalLoad = contract.driver.load;
    contract.driver.load = async () =>
      ({
        validate: () => new Promise<never>(() => undefined),
      }) as unknown as SandboxProviderDriver;

    try {
      const validation = validateSandboxConnection({
        credentials: { apiKey: "e2b_secret" },
        provider: "e2b",
        revision: "validation",
      });
      await vi.advanceTimersByTimeAsync(contract.deadlines.validate);

      await expect(validation).resolves.toEqual({
        error:
          "E2B validate exceeded its 15000ms provider-contract deadline (semantic owner: bounded provider remote operations).",
        ok: false,
      });
    } finally {
      contract.driver.load = originalLoad;
      vi.useRealTimers();
    }
  });
});

describe("retained source inspection boundary", () => {
  it("bounds provider reads and redacts connection secrets", async () => {
    const contract = getSandboxProviderContract("e2b");
    const originalLoad = contract.driver.load;
    const inspect = vi.fn().mockRejectedValue(new Error("Rejected e2b-secret"));
    contract.driver.load = async () =>
      ({
        hasRecoverableSource: inspect,
        isCredentialRefusal: () => false,
      }) as unknown as SandboxProviderDriver;
    const connection = {
      provider: "e2b" as const,
      revision: "revision-1",
      credentials: { apiKey: "e2b-secret" },
    };
    try {
      await expect(hasRecoverableSandboxSource("sandbox-1", connection)).rejects.toThrow(
        "Rejected [REDACTED]",
      );
      vi.useFakeTimers();
      inspect.mockImplementation(() => new Promise<never>(() => undefined));
      const outcome = hasRecoverableSandboxSource("sandbox-1", connection).catch(
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(contract.deadlines.hasRecoverableSource);
      expect(await outcome).toEqual(
        expect.objectContaining({ name: "SandboxProviderDeadlineError" }),
      );
    } finally {
      contract.driver.load = originalLoad;
      vi.useRealTimers();
    }
  });
});

describe("utility sandbox acquisition", () => {
  it.each(SANDBOX_PROVIDER_IDS)(
    "bounds %s acquisition and stops a late result",
    async (provider) => {
      vi.useFakeTimers();
      const contract = getSandboxProviderContract(provider);
      const originalLoad = contract.driver.load;
      let complete: (handle: SandboxHandle) => void;
      let signal: AbortSignal | undefined;
      const handle = { stop: vi.fn().mockResolvedValue(undefined) } as unknown as SandboxHandle;
      contract.driver.load = async () =>
        ({
          createUtility: (input: { signal?: AbortSignal }) => {
            signal = input.signal;
            return new Promise<SandboxHandle>((resolve) => {
              complete = resolve;
            });
          },
        }) as unknown as SandboxProviderDriver;
      try {
        const outcome = createUtilitySandbox(
          {
            workspaceId: "workspace",
            ownerId: "run",
            timeoutMs: 120_000,
            onSandboxCreated: vi.fn(),
          },
          { provider, revision: "revision", credentials: {} } as never,
        ).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(await outcome).toEqual(
          expect.objectContaining({
            name: "SandboxProviderDeadlineError",
            message: expect.stringContaining("exceeded its 60000ms"),
          }),
        );
        expect(signal?.aborted).toBe(true);
        complete!(handle);
        await vi.advanceTimersByTimeAsync(0);
        expect(handle.stop).toHaveBeenCalledOnce();
      } finally {
        contract.driver.load = originalLoad;
        vi.useRealTimers();
      }
    },
  );
});

describe("sandbox stop and list outcomes", () => {
  const connection = {
    provider: "e2b",
    revision: "revision",
    credentials: { apiKey: "provider-secret" },
  } as const;
  function withDriver(driver: Partial<SandboxProviderDriver>) {
    const contract = getSandboxProviderContract("e2b");
    const originalLoad = contract.driver.load;
    contract.driver.load = async () =>
      ({ isCredentialRefusal: () => false, ...driver }) as unknown as SandboxProviderDriver;
    return () => {
      contract.driver.load = originalLoad;
    };
  }

  it("resolves true only when the provider confirms a stop", async () => {
    const restore = withDriver({ stopById: vi.fn().mockResolvedValue(undefined) });
    try {
      await expect(stopSandboxById("sbx-1", { connection })).resolves.toBe(true);
    } finally {
      restore();
    }
  });

  it("resolves false for a failed best-effort stop and throws with throwOnError", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const restore = withDriver({
      stopById: vi.fn().mockRejectedValue(new Error("403 key provider-secret revoked")),
    });
    try {
      await expect(stopSandboxById("sbx-1", { connection })).resolves.toBe(false);
      expect(error).toHaveBeenCalledWith("[sandbox] failed to stop sandbox", {
        error: "403 key [REDACTED] revoked",
        provider: "e2b",
        sandboxId: "sbx-1",
      });
      await expect(stopSandboxById("sbx-1", { connection, throwOnError: true })).rejects.toThrow(
        "revoked",
      );
    } finally {
      restore();
      error.mockRestore();
    }
  });

  it("throws a listing failure instead of reporting nothing running", async () => {
    const restore = withDriver({
      listRunning: vi.fn().mockRejectedValue(new Error("401 invalid key provider-secret")),
    });
    try {
      await expect(listRunningSandboxes({ connection })).rejects.toThrow("401 invalid key");
    } finally {
      restore();
    }
  });

  it("types refused credentials for every existing-resource call and redacts them", async () => {
    const refuse = vi.fn().mockRejectedValue(new Error("401 invalid key provider-secret"));
    const restore = withDriver({
      findAcquisition: refuse,
      hasRecoverableSource: refuse,
      isCredentialRefusal: () => true,
      listRunning: refuse,
      stopById: refuse,
    });
    const refused = expect.objectContaining({
      message: "401 invalid key [REDACTED]",
      name: "SandboxCredentialsRefusedError",
      provider: "e2b",
    });
    try {
      await expect(listRunningSandboxes({ connection })).rejects.toEqual(refused);
      await expect(hasRecoverableSandboxSource("sbx-1", connection)).rejects.toEqual(refused);
      await expect(
        findSandboxAcquisition({ operationId: "operation", workspaceId: "workspace" }, connection),
      ).rejects.toEqual(refused);
      await expect(stopSandboxById("sbx-1", { connection, throwOnError: true })).rejects.toEqual(
        refused,
      );
    } finally {
      restore();
    }
  });

  it("refuses to list without a connection outside fake mode", async () => {
    vi.stubEnv("WALLIE_SANDBOX_IMPL", "vercel");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(listRunningSandboxes()).rejects.toThrow("without a connection");
      await expect(stopSandboxById("sbx-1")).resolves.toBe(false);
    } finally {
      error.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("lists and stops fake sandboxes in fake mode", async () => {
    vi.stubEnv("WALLIE_SANDBOX_IMPL", "fake");
    try {
      const sandbox = new FakeSandbox("fake-outcome-sandbox");
      expect((await listRunningSandboxes()).map(({ id }) => id)).toContain(sandbox.id);
      await expect(stopSandboxById(sandbox.id)).resolves.toBe(true);
      expect((await listRunningSandboxes()).map(({ id }) => id)).not.toContain(sandbox.id);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("dispatches detached sandboxes to the connection's driver unchanged", async () => {
    const handle = { id: "sbx-detached" };
    const providerError = new Error("402 provider-secret Payment Required");
    const createDetached = vi
      .fn()
      .mockResolvedValueOnce(handle)
      .mockRejectedValueOnce(providerError);
    const attachDetached = vi.fn().mockResolvedValue(handle);
    const restore = withDriver({ attachDetached, createDetached });
    const input = { env: () => ({}), labels: { wallie_workspace_id: "w" }, timeoutMs: 1_000 };
    try {
      await expect(createDetachedSandbox(input, connection)).resolves.toBe(handle);
      expect(createDetached).toHaveBeenCalledWith(
        { ...input, signal: expect.any(AbortSignal) },
        connection,
      );
      await expect(createDetachedSandbox(input, connection)).rejects.toBe(providerError);
      await expect(attachDetachedSandbox("sbx-detached", connection)).resolves.toBe(handle);
      expect(attachDetached).toHaveBeenCalledWith("sbx-detached", connection);
    } finally {
      restore();
    }
  });

  it("stops waiting for a detached sandbox that never starts, and stops it if it arrives late", async () => {
    vi.useFakeTimers();
    const late = Promise.withResolvers<{ id: string; stop: () => Promise<void> }>();
    let providerSignal: AbortSignal | undefined;
    const createDetached = vi.fn((input: { signal?: AbortSignal }) => {
      providerSignal = input.signal;
      return late.promise;
    });
    const restore = withDriver({ createDetached } as unknown as Partial<SandboxProviderDriver>);
    try {
      const pending = createDetachedSandbox(
        { env: () => ({}), labels: {}, timeoutMs: 660_000 },
        connection,
      ).catch((reason: unknown) => reason);
      await vi.advanceTimersByTimeAsync(DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS - 1);
      expect(providerSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      const error = await pending;
      expect(error).toBeInstanceOf(SandboxProviderDeadlineError);
      expect(error).toMatchObject({
        operation: "acquire",
        provider: "e2b",
        timeoutMs: DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS,
      });
      expect(providerSignal?.aborted).toBe(true);

      const stop = vi.fn().mockResolvedValue(undefined);
      late.resolve({ id: "sbx-late", stop });
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it("stops waiting for a detached sandbox reattach, and only closes a late handle", async () => {
    vi.useFakeTimers();
    const late = Promise.withResolvers<{ close: () => Promise<void>; stop: () => Promise<void> }>();
    const attachDetached = vi.fn(() => late.promise);
    const restore = withDriver({ attachDetached } as unknown as Partial<SandboxProviderDriver>);
    try {
      const pending = attachDetachedSandbox("sbx-detached", connection).catch(
        (reason: unknown) => reason,
      );
      await vi.advanceTimersByTimeAsync(DETACHED_SANDBOX_ATTACH_TIMEOUT_MS);

      await expect(pending).resolves.toBeInstanceOf(SandboxProviderDeadlineError);

      const handle = { close: vi.fn().mockResolvedValue(undefined), stop: vi.fn() };
      late.resolve(handle);
      await vi.waitFor(() => expect(handle.close).toHaveBeenCalledOnce());
      expect(handle.stop).not.toHaveBeenCalled();
    } finally {
      restore();
      vi.useRealTimers();
    }
  });
});

describe("provider credential refusals", () => {
  const failure = (message: string, fields: object = {}) =>
    Object.assign(new Error(message), fields);

  it.each([
    ["e2b", failure("Unauthorized", { name: "AuthenticationError" }), true],
    ["e2b", failure("503: unavailable", { name: "SandboxError" }), false],
    ["daytona", failure("Invalid credentials", { statusCode: 401 }), true],
    ["daytona", failure("Forbidden", { statusCode: 403 }), true],
    ["daytona", failure("Bad gateway", { statusCode: 502 }), false],
    ["vercel", failure("Refused", { response: { status: 401 } }), true],
    ["vercel", failure("Wrapped", { cause: failure("", { response: { status: 403 } }) }), true],
    ["vercel", failure("Unavailable", { response: { status: 503 } }), false],
  ] as const)("reads a %s failure (%s) as refused: %s", async (provider, error, refused) => {
    const driver = await getSandboxProviderContract(provider).driver.load();
    expect(driver.isCredentialRefusal(error)).toBe(refused);
  });
});
