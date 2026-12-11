import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  validateVercelSandboxCredentialsUnbounded: vi.fn(),
}));

vi.mock("@/lib/vercel-sandbox/server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/vercel-sandbox/server")>(
    "@/lib/vercel-sandbox/server",
  );
  return {
    ...actual,
    validateVercelSandboxCredentialsUnbounded: mocked.validateVercelSandboxCredentialsUnbounded,
  };
});

import { getSandboxProviderContract } from "@/lib/sandbox/provider-contract";
import { encryptSecretValue } from "@/lib/secrets/crypto";

import {
  getEnabledSandboxProviders,
  loadDaytonaSandboxConnectionPreview,
  loadWorkspaceSandboxConnection,
  normalizeDaytonaApiUrl,
  validateVercelSandboxCredentials,
} from "./server";

const previousAllowlist = process.env.WALLIE_DAYTONA_API_URL_ALLOWLIST;
const previousEnabled = process.env.WALLIE_ENABLED_SANDBOX_PROVIDERS;

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  if (previousAllowlist === undefined) delete process.env.WALLIE_DAYTONA_API_URL_ALLOWLIST;
  else process.env.WALLIE_DAYTONA_API_URL_ALLOWLIST = previousAllowlist;
  if (previousEnabled === undefined) delete process.env.WALLIE_ENABLED_SANDBOX_PROVIDERS;
  else process.env.WALLIE_ENABLED_SANDBOX_PROVIDERS = previousEnabled;
});

describe("sandbox connection validation deadlines", () => {
  it("bounds the complete Vercel credential validation path with the provider contract", async () => {
    vi.useFakeTimers();
    const credentials = {
      projectId: "prj_123",
      teamId: "team_123",
      token: "vca_secret",
    };
    mocked.validateVercelSandboxCredentialsUnbounded.mockImplementation(
      () => new Promise<never>(() => undefined),
    );

    const validation = validateVercelSandboxCredentials(credentials);
    await vi.advanceTimersByTimeAsync(getSandboxProviderContract("vercel").deadlines.validate);

    await expect(validation).resolves.toEqual({
      error:
        "Vercel Sandbox validate exceeded its 15000ms provider-contract deadline (semantic owner: bounded provider remote operations).",
      ok: false,
    });
    expect(mocked.validateVercelSandboxCredentialsUnbounded).toHaveBeenCalledWith(credentials);
  });
});

describe("Daytona control-plane policy", () => {
  it("allows Daytona Cloud by default and normalizes trailing slashes", () => {
    expect(normalizeDaytonaApiUrl()).toBe("https://app.daytona.io/api");
    expect(normalizeDaytonaApiUrl("https://app.daytona.io/api///")).toBe(
      "https://app.daytona.io/api",
    );
  });

  it("allows only exact deployment-approved HTTPS endpoints", () => {
    process.env.WALLIE_DAYTONA_API_URL_ALLOWLIST = "https://daytona.acme.test/api/";
    expect(normalizeDaytonaApiUrl("https://daytona.acme.test/api")).toBe(
      "https://daytona.acme.test/api",
    );
    expect(() => normalizeDaytonaApiUrl("https://daytona.acme.test/other")).toThrow(/not allowed/);
  });

  it("rejects insecure URLs, embedded credentials, queries, and fragments", () => {
    for (const value of [
      "http://daytona.acme.test/api",
      "https://user:pass@daytona.acme.test/api",
      "https://daytona.acme.test/api?token=x",
      "https://daytona.acme.test/api#fragment",
    ]) {
      expect(() => normalizeDaytonaApiUrl(value)).toThrow();
    }
  });

  it("reports stored connections rejected by the current allowlist as invalid", async () => {
    const row = {
      api_key_preview: "daytona_…1234",
      api_url: "https://retired-daytona.example/api",
      connection_revision: "revision-daytona",
      encrypted_api_key: "encrypted-key",
      last_validated_at: "2026-07-22T00:00:00.000Z",
      last_validation_error: null,
      status: "connected",
      target: null,
      updated_at: "2026-07-22T00:00:00.000Z",
      workspace_id: "workspace-1",
    };
    const maybeSingle = vi.fn(async () => ({ data: row, error: null }));
    const admin = {
      from: vi.fn(() => ({
        select: () => ({ eq: () => ({ maybeSingle }) }),
      })),
    };

    await expect(
      loadDaytonaSandboxConnectionPreview(admin as never, row.workspace_id),
    ).resolves.toMatchObject({
      lastValidationError: "Daytona API URL is not allowed by this Wallie deployment.",
      status: "error",
    });
    await expect(
      loadWorkspaceSandboxConnection(admin as never, row.workspace_id, "daytona"),
    ).rejects.toMatchObject({
      message: "Daytona API URL is not allowed by this Wallie deployment.",
      name: "SandboxConnectionInvalidError",
      provider: "daytona",
    });
  });
});

describe("E2B sandbox template", () => {
  function adminWithE2BRow(template: string | null) {
    const row = {
      api_key_preview: "e2b_…1234",
      connection_revision: "revision-e2b",
      encrypted_api_key: encryptSecretValue("e2b_secret"),
      last_validated_at: "2026-07-22T00:00:00.000Z",
      last_validation_error: null,
      status: "connected",
      template,
      updated_at: "2026-07-22T00:00:00.000Z",
      workspace_id: "workspace-1",
    };
    const select = vi.fn(() => ({
      eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }),
    }));
    return { admin: { from: vi.fn(() => ({ select })) }, select };
  }

  it("carries a saved template into the runtime connection and its preview", async () => {
    vi.stubEnv("WALLIE_ENCRYPTION_KEY", "sandbox-connection-template-test-key");
    const { admin, select } = adminWithE2BRow("wallie-8gb");

    await expect(
      loadWorkspaceSandboxConnection(admin as never, "workspace-1", "e2b"),
    ).resolves.toMatchObject({
      connection: {
        credentials: { apiKey: "e2b_secret", template: "wallie-8gb" },
        provider: "e2b",
        revision: "revision-e2b",
      },
      preview: { template: "wallie-8gb" },
    });
    expect(select).toHaveBeenCalledWith(expect.stringContaining("template"));
  });

  it("uses the E2B base template when none is saved", async () => {
    vi.stubEnv("WALLIE_ENCRYPTION_KEY", "sandbox-connection-template-test-key");
    const { admin } = adminWithE2BRow(null);

    const record = await loadWorkspaceSandboxConnection(admin as never, "workspace-1", "e2b");

    expect(record?.connection.credentials).toEqual({ apiKey: "e2b_secret", template: undefined });
    expect(record?.preview).toMatchObject({ template: null });
  });
});

describe("sandbox provider rollout gating", () => {
  it("defaults to all providers and supports an incremental allowlist", () => {
    delete process.env.WALLIE_ENABLED_SANDBOX_PROVIDERS;
    expect(getEnabledSandboxProviders()).toEqual(["vercel", "e2b", "daytona"]);
    process.env.WALLIE_ENABLED_SANDBOX_PROVIDERS = "vercel, e2b";
    expect(getEnabledSandboxProviders()).toEqual(["vercel", "e2b"]);
  });
});
