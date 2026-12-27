import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  loadVercelSandboxConnectionPreview: vi.fn(),
  validateVercelSandboxCredentialsUnbounded: vi.fn(),
}));

vi.mock("@/lib/vercel-sandbox/server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/vercel-sandbox/server")>(
    "@/lib/vercel-sandbox/server",
  );
  return {
    ...actual,
    loadVercelSandboxConnectionPreview: mocked.loadVercelSandboxConnectionPreview,
    validateVercelSandboxCredentialsUnbounded: mocked.validateVercelSandboxCredentialsUnbounded,
  };
});

import { getSandboxProviderContract } from "@/lib/sandbox/provider-contract";
import { encryptSecretValue } from "@/lib/secrets/crypto";

import {
  adoptSandboxProviderIfNoDefault,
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

  it.each([
    ["http://daytona.acme.test/api", /must use HTTPS/],
    ["https://user:pass@daytona.acme.test/api", /cannot contain credentials/],
    ["https://daytona.acme.test/api?token=x", /cannot contain credentials/],
    ["https://daytona.acme.test/api#fragment", /cannot contain credentials/],
  ])("rejects %s even when its endpoint is approved", (url, reason) => {
    process.env.WALLIE_DAYTONA_API_URL_ALLOWLIST = "https://daytona.acme.test/api";
    expect(() => normalizeDaytonaApiUrl(url)).toThrow(reason);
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
    vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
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
    vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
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

describe("adoptSandboxProviderIfNoDefault", () => {
  const workspaceId = "workspace-1";
  const memberId = "member-1";
  const e2bRow = {
    api_key_preview: "e2b_…1234",
    connection_revision: "revision-e2b",
    last_validated_at: "2026-07-22T00:00:00.000Z",
    last_validation_error: null,
    status: "connected",
    template: null,
    updated_at: "2026-07-22T00:00:00.000Z",
    workspace_id: workspaceId,
  };
  const vercelPreview = {
    connectionRevision: "revision-vercel",
    lastValidationError: null,
    projectId: "prj_123",
    projectName: "wallie-sandboxes",
    status: "connected" as const,
    teamId: "team_123",
    tokenPreview: "vca_…1234",
    updatedAt: "2026-07-22T00:00:00.000Z",
    workspaceId,
  };

  function fakeAdmin(input: {
    activeProvider: string;
    e2b?: typeof e2bRow | null;
    rpcResult?: string;
  }) {
    const settings = { active_provider: input.activeProvider, revision: 4, updated_at: null };
    const rows: Record<string, unknown> = {
      workspace_daytona_sandbox_connections: null,
      workspace_e2b_sandbox_connections: input.e2b ?? null,
      workspace_sandbox_settings: settings,
    };
    const rpc = vi.fn(async (_name: string, args: { target_provider: string }) => {
      const result = input.rpcResult ?? "updated";
      if (result === "updated") {
        settings.active_provider = args.target_provider;
        settings.revision += 1;
      }
      return { data: result, error: null };
    });
    const admin = {
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
          }),
        }),
      }),
      rpc,
    };
    return { admin: admin as never, rpc };
  }

  it("adopts the saved provider when the default has no connection", async () => {
    mocked.loadVercelSandboxConnectionPreview.mockResolvedValue(null);
    const { admin, rpc } = fakeAdmin({ activeProvider: "vercel", e2b: e2bRow });

    const settings = await adoptSandboxProviderIfNoDefault({
      admin,
      memberId,
      provider: "e2b",
      workspaceId,
    });

    expect(rpc).toHaveBeenCalledWith("set_active_sandbox_provider", {
      actor_member_id: memberId,
      expected_revision: 4,
      target_provider: "e2b",
      target_workspace_id: workspaceId,
    });
    expect(settings.activeProvider).toBe("e2b");
    expect(settings.revision).toBe(5);
    expect(settings.connections.e2b?.status).toBe("connected");
  });

  it("keeps a default that has a saved connection, even one that is failing", async () => {
    mocked.loadVercelSandboxConnectionPreview.mockResolvedValue({
      ...vercelPreview,
      lastValidationError: "Vercel rejected the token or team access.",
      status: "error",
    });
    const { admin, rpc } = fakeAdmin({ activeProvider: "vercel", e2b: e2bRow });

    const settings = await adoptSandboxProviderIfNoDefault({
      admin,
      memberId,
      provider: "e2b",
      workspaceId,
    });

    expect(rpc).not.toHaveBeenCalled();
    expect(settings.activeProvider).toBe("vercel");
  });

  it("does nothing when the saved provider is already the default", async () => {
    mocked.loadVercelSandboxConnectionPreview.mockResolvedValue(vercelPreview);
    const { admin, rpc } = fakeAdmin({ activeProvider: "vercel" });

    await adoptSandboxProviderIfNoDefault({ admin, memberId, provider: "vercel", workspaceId });

    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["stale", "active", "locked"])(
    "keeps the current default when the switch returns %s",
    async (rpcResult) => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mocked.loadVercelSandboxConnectionPreview.mockResolvedValue(null);
      const { admin, rpc } = fakeAdmin({ activeProvider: "vercel", e2b: e2bRow, rpcResult });

      const settings = await adoptSandboxProviderIfNoDefault({
        admin,
        memberId,
        provider: "e2b",
        workspaceId,
      });

      expect(rpc).toHaveBeenCalledOnce();
      expect(settings.activeProvider).toBe("vercel");
      expect(settings.connections.e2b?.status).toBe("connected");
      expect(warning).toHaveBeenCalledWith(
        "[sandbox-connection] kept the workspace default after saving a connection",
        expect.objectContaining({ provider: "e2b", workspaceId }),
      );
      warning.mockRestore();
    },
  );
});
