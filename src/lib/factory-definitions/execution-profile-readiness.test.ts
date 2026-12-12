import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const sandbox = vi.hoisted(() => ({
  enabled: vi.fn(),
  preview: vi.fn(),
  state: vi.fn(),
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  getEnabledSandboxProviders: sandbox.enabled,
  loadDaytonaSandboxConnectionPreview: sandbox.preview,
  loadE2BSandboxConnectionPreview: sandbox.preview,
}));
vi.mock("@/lib/vercel-sandbox/server", () => ({
  loadVercelSandboxConnectionPreview: sandbox.preview,
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  readSandboxCapabilityCheckState: sandbox.state,
}));

import { resolveFactoryExecutionProfile } from "./execution-profile";
import {
  checkFactoryDefinitionReadiness,
  checkFactoryProfileCredentialReadiness,
  checkFactoryProfileSandboxReadiness,
} from "./execution-profile-readiness";

const scope = { workspaceId: "workspace", factoryId: "factory" };
const humanDefinition = {
  agent: { provider: "opencode", model: "openai/gpt-5.6-sol" },
  sandboxProvider: "vercel",
} as const;
const serviceDefinition = {
  ...humanDefinition,
  executionGrant: { id: "grant", version: 2 },
  credentialBindingId: "binding",
  implementationAgent: { agentId: "agent" },
};

function credentialDatabase(result: unknown, status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(result, { status }));
  const admin = createClient<Database>("https://database.example.test", "test-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch },
  });
  return { admin, fetch };
}

describe("factory execution credential readiness", () => {
  it("checks only the exact scoped service binding, never the human invoker", async () => {
    const profile = resolveFactoryExecutionProfile(serviceDefinition, "human-invoker");
    const { admin, fetch } = credentialDatabase("ready");
    await expect(
      checkFactoryProfileCredentialReadiness({ ...scope, admin, profile }),
    ).resolves.toEqual({
      status: "ready",
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://database.example.test/rest/v1/rpc/check_factory_credential_binding",
      expect.objectContaining({
        body: JSON.stringify({
          p_workspace_id: "workspace",
          p_factory_id: "factory",
          p_binding_id: "binding",
          p_execution_grant_id: "grant",
          p_execution_grant_version: 2,
          p_factory_agent_id: "agent",
          p_agent_provider: "opencode",
          p_agent_model: "openai/gpt-5.6-sol",
        }),
      }),
    );
  });

  it("checks the original human owner's credential for the pinned model", async () => {
    const profile = resolveFactoryExecutionProfile(humanDefinition, "original-owner");
    const { admin, fetch } = credentialDatabase("ready");
    await expect(
      checkFactoryProfileCredentialReadiness({ ...scope, admin, profile }),
    ).resolves.toEqual({
      status: "ready",
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://database.example.test/rest/v1/rpc/check_session_agent_credential",
      expect.objectContaining({
        body: JSON.stringify({
          p_workspace_id: "workspace",
          p_creator_member_id: "original-owner",
          p_agent_provider: "opencode",
          p_agent_model: "openai/gpt-5.6-sol",
        }),
      }),
    );
  });

  it("keeps an unbound service profile unavailable without consulting a human credential", async () => {
    const profile = resolveFactoryExecutionProfile(
      { ...serviceDefinition, credentialBindingId: undefined },
      "human-invoker",
    );
    const { admin, fetch } = credentialDatabase("ready");
    await expect(
      checkFactoryProfileCredentialReadiness({ ...scope, admin, profile }),
    ).resolves.toEqual({
      status: "unavailable",
      reason: "Choose an available service credential binding in Factory Definition.",
      code: "binding_missing",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["revoked", "grant_unavailable"])(
    "keeps a %s service binding unavailable",
    async (value) => {
      const profile = resolveFactoryExecutionProfile(serviceDefinition, "human-invoker");
      const { admin, fetch } = credentialDatabase(value);
      await expect(
        checkFactoryProfileCredentialReadiness({ ...scope, admin, profile }),
      ).resolves.toMatchObject({
        status: "unavailable",
        reason: expect.stringContaining(
          value === "revoked" ? "active service credential" : "execution grant",
        ),
        code: value === "revoked" ? "binding_revoked" : "grant_unavailable",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["expired", "reconnect_required"])(
    "directs the original owner to reconnect for a %s credential",
    async (value) => {
      const profile = resolveFactoryExecutionProfile(humanDefinition, "original-owner");
      const { admin } = credentialDatabase(value);
      await expect(
        checkFactoryProfileCredentialReadiness({ ...scope, admin, profile }),
      ).resolves.toEqual({
        status: "unavailable",
        reason: "Reconnect the session owner’s OpenCode openai API key in Settings.",
        code: "credential_reconnect",
      });
    },
  );

  it("returns an actionable message when the selected OpenCode provider has no credential", async () => {
    const profile = resolveFactoryExecutionProfile(humanDefinition, "original-owner");
    const { admin } = credentialDatabase("missing");
    await expect(
      checkFactoryProfileCredentialReadiness({ ...scope, admin, profile }),
    ).resolves.toEqual({
      status: "unavailable",
      reason: "Connect the session owner’s OpenCode openai API key in Settings.",
      code: "credential_not_connected",
    });
  });

  it("returns a safe unavailable message when the metadata lookup fails", async () => {
    const profile = resolveFactoryExecutionProfile(humanDefinition, "original-owner");
    const { admin } = credentialDatabase({ message: "private backend detail" }, 400);
    await expect(
      checkFactoryProfileCredentialReadiness({ ...scope, admin, profile }),
    ).resolves.toEqual({
      status: "unavailable",
      reason: "Could not verify the session owner’s agent credential. Try again.",
      code: "check_error",
    });
  });
});

describe("factory sandbox readiness", () => {
  const profile = { provider: "codex", model: "gpt-5.5", sandboxProvider: "vercel" } as const;
  const check = () =>
    checkFactoryProfileSandboxReadiness({
      admin: {} as never,
      workspaceId: "workspace",
      repositoryId: "repository",
      digest: "digest",
      profile,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    sandbox.enabled.mockReturnValue(["vercel"]);
    sandbox.preview.mockResolvedValue({ status: "connected", connectionRevision: "rev-1" });
    sandbox.state.mockResolvedValue("current");
  });

  it("is ready when the connection exists and the check for this runtime passed", async () => {
    await expect(check()).resolves.toEqual({ status: "ready" });
    expect(sandbox.state).toHaveBeenCalledWith({
      admin: {},
      agent: { provider: "codex", model: "gpt-5.5" },
      connection: { provider: "vercel", revision: "rev-1" },
      definitionDigest: "digest",
      repositoryId: "repository",
      workspaceId: "workspace",
    });
  });

  it("reports a provider disabled in this deployment before reading the connection", async () => {
    sandbox.enabled.mockReturnValue(["e2b"]);
    await expect(check()).resolves.toMatchObject({ code: "sandbox_disabled" });
    expect(sandbox.preview).not.toHaveBeenCalled();
  });

  it("reports a missing workspace connection before reading checks", async () => {
    sandbox.preview.mockResolvedValue(null);
    await expect(check()).resolves.toMatchObject({ code: "sandbox_not_connected" });
    expect(sandbox.state).not.toHaveBeenCalled();
  });

  it.each([
    ["failed", "check_failed"],
    ["running", "check_running"],
    ["stale", "check_stale"],
    ["missing", "check_missing"],
  ] as const)("reports a %s capability check", async (state, code) => {
    sandbox.state.mockResolvedValue(state);
    await expect(check()).resolves.toMatchObject({ status: "unavailable", code });
  });
});

describe("factory definition readiness", () => {
  it("checks the viewer's own credential for the definition and each stage runtime", async () => {
    sandbox.enabled.mockReturnValue(["vercel"]);
    sandbox.preview.mockResolvedValue({ status: "connected", connectionRevision: "rev-1" });
    sandbox.state.mockResolvedValue("current");
    const { admin, fetch } = credentialDatabase("ready");
    const result = await checkFactoryDefinitionReadiness({
      admin,
      definition: {
        ...humanDefinition,
        repositoryId: "repository",
        stages: [{ id: "plan" }, { id: "build", agent: { provider: "codex", model: "gpt-5.5" } }],
      } as never,
      digest: "digest",
      factoryId: "factory",
      viewerMemberId: "viewer",
      workspaceId: "workspace",
    });
    expect(result.profile.credentialAuthority).toEqual({ kind: "human", memberId: "viewer" });
    expect(result.readiness).toEqual({
      status: "checked",
      credential: { status: "ready" },
      sandbox: { status: "ready" },
    });
    expect(result.stageRuntimes).toHaveLength(1);
    expect(result.stageRuntimes[0]).toMatchObject({
      stageIds: ["build"],
      profile: { provider: "codex", model: "gpt-5.5" },
    });
    const owners = fetch.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)).p_creator_member_id,
    );
    expect(owners).toEqual(["viewer", "viewer"]);
  });
});
