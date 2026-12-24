import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  decryptSecretValue: vi.fn((value: string) => value.replace(/^encrypted:/, "")),
}));

vi.mock("@/lib/secrets/crypto", () => ({
  decryptSecretValue: mocked.decryptSecretValue,
}));

import {
  getOpenCodeAuthForSession,
  getOpenCodeAuthForUser,
  getOpenCodeCredentialForUser,
  listOpenCodeProviderCredentialMeta,
  OpenCodeNotConnectedError,
} from "@/lib/opencode/tokens";

function adminWithRows(rows: Record<string, unknown>) {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => {
          const result = { data: rows[table] ?? null, error: null };
          return {
            eq: () => ({
              maybeSingle: async () => result,
            }),
            maybeSingle: async () => result,
            order: async () => ({
              data: Array.isArray(rows[table]) ? rows[table] : [],
              error: null,
            }),
          };
        },
      }),
    }),
  } as never;
}

describe("OpenCode credentials", () => {
  it("returns a decrypted Zen API key", async () => {
    const credential = await getOpenCodeCredentialForUser(
      adminWithRows({
        user_opencode_credentials: { encrypted_api_key: "encrypted:zen-test-key" },
      }),
      "user-1",
    );

    expect(credential).toEqual({ secret: "zen-test-key" });
  });

  it("throws a clear not-connected error when no key exists", async () => {
    await expect(getOpenCodeCredentialForUser(adminWithRows({}), "user-1")).rejects.toThrow(
      OpenCodeNotConnectedError,
    );
  });

  it("loads the session owner's Zen key in one authorized read", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        {
          user_id: "owner-1",
          encrypted_api_key: "encrypted:zen-owner-key",
          zen_encrypted_api_key: null,
        },
      ],
      error: null,
    });
    const admin = { rpc } as never;

    await expect(
      getOpenCodeAuthForSession(
        admin,
        { creator_member_id: "member-1", workspace_id: "workspace-1" },
        "opencode/gpt-5.6-sol",
      ),
    ).resolves.toEqual({ credential: { secret: "zen-owner-key" }, providerCredentials: {} });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("load_session_opencode_credentials", {
      p_creator_member_id: "member-1",
      p_workspace_id: "workspace-1",
      p_provider_id: "opencode",
    });
  });

  it("rejects sessions without a human owner", async () => {
    await expect(
      getOpenCodeAuthForSession(
        adminWithRows({}),
        { creator_member_id: null, workspace_id: "workspace-1" },
        "opencode/gpt-5.6-sol",
      ),
    ).rejects.toThrow(/Session has no active human owner/);
  });
});

describe("OpenCode per-provider auth", () => {
  it("loads the Zen key for opencode/* models", async () => {
    const auth = await getOpenCodeAuthForUser(
      adminWithRows({
        user_opencode_credentials: { encrypted_api_key: "encrypted:zen-test-key" },
      }),
      "user-1",
      "opencode/gpt-5.6-sol",
    );

    expect(auth).toEqual({
      credential: { secret: "zen-test-key" },
      providerCredentials: {},
    });
  });

  it("loads the matching custom provider key and optional Zen key", async () => {
    const auth = await getOpenCodeAuthForUser(
      adminWithRows({
        user_opencode_credentials: { encrypted_api_key: "encrypted:zen-test-key" },
        user_opencode_provider_credentials: { encrypted_api_key: "encrypted:go-key" },
      }),
      "user-1",
      "opencode-go/glm-5.3",
    );

    expect(auth).toEqual({
      credential: { secret: "zen-test-key" },
      providerCredentials: { "opencode-go": { secret: "go-key" } },
    });
  });

  it("runs a custom provider without a Zen key", async () => {
    const auth = await getOpenCodeAuthForUser(
      adminWithRows({
        user_opencode_provider_credentials: { encrypted_api_key: "encrypted:go-key" },
      }),
      "user-1",
      "opencode-go/glm-5.3",
    );

    expect(auth).toEqual({
      credential: null,
      providerCredentials: { "opencode-go": { secret: "go-key" } },
    });
  });

  it("fails fast when a custom provider has no stored key", async () => {
    await expect(
      getOpenCodeAuthForUser(
        adminWithRows({
          user_opencode_credentials: { encrypted_api_key: "encrypted:zen-test-key" },
        }),
        "user-1",
        "opencode-go/glm-5.3",
      ),
    ).rejects.toThrow(/OpenCode provider "opencode-go" is not connected/);
  });

  it("rejects invalid model ids before looking up credentials", async () => {
    await expect(
      getOpenCodeAuthForUser(adminWithRows({}), "user-1", "gpt-5.6-sol"),
    ).rejects.toThrow(/not a valid "<provider-id>\/<model-id>" identifier/);
  });

  it.each([null, "encrypted:zen-owner-key"])(
    "loads custom session auth and optional Zen key together (%s)",
    async (zenKey) => {
      const rpc = vi.fn().mockResolvedValue({
        data: [
          {
            user_id: "owner-1",
            encrypted_api_key: "encrypted:go-owner-key",
            zen_encrypted_api_key: zenKey,
          },
        ],
        error: null,
      });
      const admin = { rpc } as never;

      await expect(
        getOpenCodeAuthForSession(
          admin,
          { creator_member_id: "member-1", workspace_id: "workspace-1" },
          "opencode-go/glm-5.3",
        ),
      ).resolves.toEqual({
        credential: zenKey ? { secret: "zen-owner-key" } : null,
        providerCredentials: { "opencode-go": { secret: "go-owner-key" } },
      });
      expect(rpc).toHaveBeenCalledExactlyOnceWith("load_session_opencode_credentials", {
        p_creator_member_id: "member-1",
        p_workspace_id: "workspace-1",
        p_provider_id: "opencode-go",
      });
    },
  );

  it("lists provider credential metadata without secrets", async () => {
    const providers = await listOpenCodeProviderCredentialMeta(
      adminWithRows({
        user_opencode_provider_credentials: [
          {
            credential_generation: "11111111-1111-4111-8111-111111111111",
            provider_id: "opencode-go",
            updated_at: "2026-09-01T00:00:00.000Z",
          },
        ],
      }),
      "user-1",
    );

    expect(providers).toEqual([
      {
        credentialTag: "11111111-1111-4111-8111-111111111111",
        providerId: "opencode-go",
        updatedAt: "2026-09-01T00:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(providers)).not.toContain("encrypted");
  });
});
