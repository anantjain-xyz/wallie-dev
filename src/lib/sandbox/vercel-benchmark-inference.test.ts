import { beforeEach, describe, expect, it, vi } from "vitest";

import { createVercelQualifiedBenchmarkReplaySandbox } from "./vercel";

const mocked = vi.hoisted(() => ({ sandboxCreate: vi.fn() }));

vi.mock("@vercel/sandbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/sandbox")>();
  return { APIError: actual.APIError, Sandbox: { create: mocked.sandboxCreate } };
});

const connection = {
  credentials: { projectId: "prj_123", teamId: "team_123", token: "vca_secret" },
  provider: "vercel" as const,
  revision: "revision-1",
};
const proxyUrl = "https://wallie.test/api/internal/benchmark-openai";

function nativeSandbox() {
  let networkPolicy: unknown = { allow: ["github.com"] };
  return {
    name: "sandbox-1",
    get networkPolicy() {
      return networkPolicy;
    },
    currentSession: () => ({ networkPolicy }),
    update: vi.fn(async ({ networkPolicy: next }: { networkPolicy: unknown }) => {
      networkPolicy = next;
    }),
    runCommand: vi.fn(),
    stop: vi.fn(),
    writeFiles: vi.fn(),
    readFileToBuffer: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Vercel qualified benchmark inference policy", () => {
  it("routes only the exact inference host through the relay", async () => {
    const native = nativeSandbox();
    mocked.sandboxCreate.mockResolvedValueOnce(native);
    const signal = new AbortController().signal;
    const handle = await createVercelQualifiedBenchmarkReplaySandbox(
      { workspaceId: "workspace", ownerId: "trial", timeoutMs: 60_000, onSandboxCreated: vi.fn() },
      connection,
      {
        image: `vcr.vercel.com/fixture/sandbox@sha256:${"a".repeat(64)}`,
        proxyUrl,
        inferenceHost: "api.openai.com",
      },
    );

    await handle.sealBenchmarkInference(signal);

    expect(native.update.mock.calls).toEqual([
      [{ networkPolicy: "deny-all" }, { signal }],
      [
        {
          networkPolicy: {
            allow: {
              "api.openai.com": [
                { forwardURL: "https://wallie.test/api/internal/benchmark-openai" },
              ],
            },
          },
        },
        { signal },
      ],
    ]);
  });

  it("routes the trial provider's own host, not a fixed one", async () => {
    const native = nativeSandbox();
    mocked.sandboxCreate.mockResolvedValueOnce(native);
    const signal = new AbortController().signal;
    const handle = await createVercelQualifiedBenchmarkReplaySandbox(
      { workspaceId: "workspace", ownerId: "trial", timeoutMs: 60_000, onSandboxCreated: vi.fn() },
      connection,
      {
        image: `vcr.vercel.com/fixture/sandbox@sha256:${"a".repeat(64)}`,
        proxyUrl: "https://wallie.test/api/internal/benchmark-fixture",
        inferenceHost: "api.fixture-provider.test",
      },
    );
    // The sandbox reaches only the trial provider's host, routed to its relay.
    await expect(handle.sealBenchmarkInference(signal)).resolves.toBeUndefined();
    expect(native.update.mock.calls.at(-1)?.[0]).toEqual({
      networkPolicy: {
        allow: {
          "api.fixture-provider.test": [
            { forwardURL: "https://wallie.test/api/internal/benchmark-fixture" },
          ],
        },
      },
    });
  });

  it("refuses an inference host that is not a DNS name", async () => {
    await expect(
      createVercelQualifiedBenchmarkReplaySandbox(
        {
          workspaceId: "workspace",
          ownerId: "trial",
          timeoutMs: 60_000,
          onSandboxCreated: vi.fn(),
        },
        connection,
        {
          image: `vcr.vercel.com/fixture/sandbox@sha256:${"a".repeat(64)}`,
          proxyUrl,
          inferenceHost: "*",
        },
      ),
    ).rejects.toThrow("The benchmark inference profile is invalid.");
  });

  it("accepts a readback that omits handling rules but rejects another host", async () => {
    const omitted = nativeSandbox();
    let readback: unknown = { allow: ["github.com"] };
    Object.defineProperty(omitted, "networkPolicy", { get: () => readback });
    omitted.currentSession = () => ({ networkPolicy: readback });
    omitted.update.mockImplementation(async ({ networkPolicy }) => {
      readback = networkPolicy === "deny-all" ? "deny-all" : { allow: { "api.openai.com": [] } };
    });
    mocked.sandboxCreate.mockResolvedValueOnce(omitted);
    const request = {
      workspaceId: "workspace",
      ownerId: "trial",
      timeoutMs: 60_000,
      onSandboxCreated: vi.fn(),
    };
    const profile = {
      image: `vcr.vercel.com/fixture/sandbox@sha256:${"a".repeat(64)}`,
      proxyUrl,
      inferenceHost: "api.openai.com",
    };
    const signal = new AbortController().signal;
    await expect(
      (
        await createVercelQualifiedBenchmarkReplaySandbox(request, connection, profile)
      ).sealBenchmarkInference(signal),
    ).resolves.toBeUndefined();

    const other = nativeSandbox();
    readback = { allow: ["github.com"] };
    Object.defineProperty(other, "networkPolicy", { get: () => readback });
    other.currentSession = () => ({ networkPolicy: readback });
    other.update.mockImplementation(async ({ networkPolicy }) => {
      readback = networkPolicy === "deny-all" ? "deny-all" : { allow: { "example.com": [] } };
    });
    mocked.sandboxCreate.mockResolvedValueOnce(other);
    await expect(
      (
        await createVercelQualifiedBenchmarkReplaySandbox(request, connection, profile)
      ).sealBenchmarkInference(signal),
    ).rejects.toThrow("The benchmark inference network policy has not been verified.");
  });
});
