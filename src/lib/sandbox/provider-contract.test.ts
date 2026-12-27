import { describe, expect, it, vi } from "vitest";

vi.mock("./setup", () => ({ prepareSessionSandbox: vi.fn() }));

import { SANDBOX_PROVIDER_CONTRACTS } from "./provider-contract";
import { finalizeSandboxAcquisition, runBoundedSandboxProviderOperation } from "./lifecycle";
import { prepareSessionSandbox } from "./setup";
import { type SandboxHandle } from "./types";

const mockedPrepareSessionSandbox = vi.mocked(prepareSessionSandbox);

describe("sandbox provider contracts", () => {
  it("keeps Daytona deletion inside its provider-contract deadline", () => {
    expect(SANDBOX_PROVIDER_CONTRACTS.daytona.deadlines.stopById).toBeGreaterThan(60_000);
  });

  it("reserves setup time after Daytona's maximum provisioning window", () => {
    const acquireDeadline = SANDBOX_PROVIDER_CONTRACTS.daytona.deadlines.acquire;
    const maximumProvisioningTime = 30 * 60_000;

    expect(acquireDeadline - maximumProvisioningTime).toBeGreaterThanOrEqual(10 * 60_000);
  });
});

describe("sandbox provider lifecycle contract", () => {
  it("rejects caller cancellation immediately and stops a provider's late acquisition", async () => {
    const controller = new AbortController();
    let finish!: (handle: SandboxHandle) => void;
    const stop = vi.fn().mockResolvedValue(undefined);
    const started = vi.fn();
    const pending = runBoundedSandboxProviderOperation({
      provider: "e2b",
      operation: "acquire",
      signal: controller.signal,
      run: () => {
        started();
        return new Promise<SandboxHandle>((resolve) => {
          finish = resolve;
        });
      },
      onLateSuccess: (handle) => handle.stop(),
    });
    await Promise.resolve();
    expect(started).toHaveBeenCalledOnce();
    const error = new Error("attempt expired");
    const rejected = expect(pending).rejects.toBe(error);
    controller.abort(error);
    await rejected;
    finish({ stop } as unknown as SandboxHandle);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  it("retains the exact acquired handle for cleanup before honoring cancellation", async () => {
    const controller = new AbortController();
    controller.abort(new Error("expired before acquisition"));
    const onSandboxCreated = vi.fn();
    const exec = vi.fn();
    const stop = vi.fn().mockResolvedValue(undefined);
    await expect(
      finalizeSandboxAcquisition({
        handle: { id: "late-sandbox", exec, stop } as unknown as SandboxHandle,
        provider: "e2b",
        repoAlreadyCloned: false,
        request: {
          agentProvider: "codex",
          baseBranch: "main",
          branch: "work",
          installationToken: "gh",
          repoFullName: "acme/app",
          sessionId: "s",
          signal: controller.signal,
          onSandboxCreated,
        },
      }),
    ).rejects.toThrow("expired before acquisition");
    expect(onSandboxCreated).toHaveBeenCalledExactlyOnceWith({
      provider: "e2b",
      sandboxId: "late-sandbox",
    });
    expect(exec).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("stops an acquired sandbox while its setup ignores cancellation", async () => {
    let finish!: () => void;
    let started!: () => void;
    const preparing = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockedPrepareSessionSandbox.mockImplementationOnce(() => {
      started();
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const controller = new AbortController();
    const stop = vi.fn().mockResolvedValue(undefined);
    const pending = finalizeSandboxAcquisition({
      handle: { stop } as unknown as SandboxHandle,
      provider: "e2b",
      repoAlreadyCloned: false,
      request: {
        agentProvider: "codex",
        baseBranch: "main",
        branch: "work",
        installationToken: "gh",
        repoFullName: "acme/app",
        sessionId: "s",
        signal: controller.signal,
      },
    });
    await preparing;
    const rejected = expect(pending).rejects.toThrow("attempt expired");
    controller.abort(new Error("attempt expired"));
    expect(stop).toHaveBeenCalledOnce();
    finish();
    await rejected;
    expect(stop).toHaveBeenCalledOnce();
  });
});
