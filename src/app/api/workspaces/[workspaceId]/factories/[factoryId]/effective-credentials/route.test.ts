import { beforeEach, describe, expect, it, vi } from "vitest";

import { factoryEffectiveCredentialsResponseSchema } from "@/lib/factory-definitions/effective-credentials-contracts";

const mocked = vi.hoisted(() => ({
  checkFactoryDefinitionReadiness: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  readVerifiedFactoryDefinition: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  selectCurrentFactoryActivation: vi.fn(),
  selectFactory: vi.fn(),
  selectStoredFactoryDefinition: vi.fn(),
}));

vi.mock("@/lib/factory-definitions/execution-profile-readiness", () => ({
  checkFactoryDefinitionReadiness: mocked.checkFactoryDefinitionReadiness,
}));
vi.mock("@/lib/factory-definitions/storage", () => ({
  selectCurrentFactoryActivation: mocked.selectCurrentFactoryActivation,
  selectFactory: mocked.selectFactory,
  selectStoredFactoryDefinition: mocked.selectStoredFactoryDefinition,
}));
vi.mock("@/lib/factory-definitions/stored-definition", () => ({
  readVerifiedFactoryDefinition: mocked.readVerifiedFactoryDefinition,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { GET } from "./route";

const workspaceId = "a0000000-0000-4000-8000-000000000001";
const factoryId = "a0000000-0000-4000-8000-000000000002";
const memberId = "a0000000-0000-4000-8000-000000000003";
const revisionId = "a0000000-0000-4000-8000-000000000004";
const repositoryId = "a0000000-0000-4000-8000-000000000005";
const url = `http://localhost/api/workspaces/${workspaceId}/factories/${factoryId}/effective-credentials`;
const context = (params = { workspaceId, factoryId }) => ({ params: Promise.resolve(params) });
const definition = { repositoryId };
const rls = { from: vi.fn() };
const admin = { rpc: vi.fn() };

const memberProfile = {
  provider: "codex",
  model: "gpt-5.5",
  sandboxProvider: "e2b",
  credentialAuthority: { kind: "human", memberId },
};
const serviceProfile = {
  ...memberProfile,
  credentialAuthority: {
    kind: "service",
    grantId: "grant",
    grantVersion: 2,
    bindingId: "binding",
    agentId: "agent",
  },
};

function authorize(role: "owner" | "admin" | "member") {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: {
      currentMember: { id: memberId, role },
      supabase: rls,
      workspace: { id: workspaceId },
    },
  });
  mocked.createSupabaseAdminClient.mockReturnValue(admin);
  mocked.selectFactory.mockResolvedValue({ data: { id: factoryId }, error: null });
  mocked.selectCurrentFactoryActivation.mockResolvedValue({
    data: { activation_number: 4, revision_id: revisionId },
    error: null,
  });
  mocked.selectStoredFactoryDefinition.mockResolvedValue({
    data: { id: revisionId, definition_json: {}, canonical_digest: "digest" },
    error: null,
  });
  mocked.readVerifiedFactoryDefinition.mockReturnValue(definition);
}

function readiness(
  profile: typeof memberProfile | typeof serviceProfile,
  credential: object,
  sandbox: object = { status: "ready" },
  stageRuntimes: unknown[] = [],
) {
  mocked.checkFactoryDefinitionReadiness.mockResolvedValue({
    profile,
    readiness: { status: "checked", credential, sandbox },
    stageRuntimes,
  });
}

async function read() {
  const response = await GET(new Request(url), context());
  return { response, body: await response.json() };
}

beforeEach(() => vi.resetAllMocks());

describe("GET factory effective credentials", () => {
  it("rejects malformed identifiers before authorising", async () => {
    const response = await GET(new Request(url), context({ workspaceId, factoryId: "not-a-uuid" }));
    expect(response.status).toBe(400);
    expect(mocked.requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("passes through access failures", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      error: "Sign in before managing workspace settings.",
      status: 401,
    });
    const { response } = await read();
    expect(response.status).toBe(401);
    expect(mocked.checkFactoryDefinitionReadiness).not.toHaveBeenCalled();
  });

  it("lets any workspace member read it, through RLS, for their own credential only", async () => {
    authorize("member");
    readiness(memberProfile, {
      status: "unavailable",
      reason: "Connect the session owner’s Codex credential in Settings.",
      code: "credential_not_connected",
    });
    const { response, body } = await read();

    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId);
    expect(mocked.selectFactory).toHaveBeenCalledWith(rls, workspaceId, factoryId);
    expect(mocked.selectCurrentFactoryActivation).toHaveBeenCalledWith(rls, workspaceId, factoryId);
    expect(mocked.selectStoredFactoryDefinition).toHaveBeenCalledWith(rls, workspaceId, factoryId, {
      kind: "revision",
      id: revisionId,
    });
    expect(mocked.checkFactoryDefinitionReadiness).toHaveBeenCalledWith({
      admin,
      definition,
      digest: "digest",
      factoryId,
      viewerMemberId: memberId,
      workspaceId,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    // The reduced payload: no sandbox status, IDs, reasons, or member IDs.
    expect(body).toEqual({
      release: {
        activationNumber: 4,
        mode: "member",
        sandboxProvider: "e2b",
        runtimes: [{ provider: "codex", model: "gpt-5.5", credential: "credential_not_connected" }],
      },
    });
    expect(factoryEffectiveCredentialsResponseSchema.parse(body)).toEqual(body);
    expect(JSON.stringify(body)).not.toContain(memberId);
  });

  it.each(["owner", "admin"] as const)(
    "adds sandbox status and link targets for a workspace %s",
    async (role) => {
      authorize(role);
      readiness(
        memberProfile,
        { status: "ready" },
        { status: "unavailable", reason: "x", code: "check_failed" },
      );
      const { body } = await read();
      expect(body).toEqual({
        release: {
          activationNumber: 4,
          mode: "member",
          sandboxProvider: "e2b",
          runtimes: [
            { provider: "codex", model: "gpt-5.5", credential: "ready", sandbox: "check_failed" },
          ],
          manager: { revisionId, repositoryId },
        },
      });
      expect(factoryEffectiveCredentialsResponseSchema.parse(body)).toEqual(body);
    },
  );

  it("reports service-run binding readiness without grant or binding IDs", async () => {
    authorize("member");
    readiness(serviceProfile, {
      status: "unavailable",
      reason: "Choose an available service credential binding in Factory Definition.",
      code: "binding_missing",
    });
    const { body } = await read();
    expect(body.release).toMatchObject({
      mode: "service",
      runtimes: [{ credential: "binding_missing" }],
    });
    expect(JSON.stringify(body)).not.toMatch(/grant|binding"/u);
  });

  it("lists each stage runtime after the definition runtime", async () => {
    authorize("admin");
    readiness(memberProfile, { status: "ready" }, { status: "ready" }, [
      {
        stageIds: ["stage"],
        profile: { ...memberProfile, provider: "claude-code", model: "claude-sonnet-4-6" },
        readiness: { status: "unavailable", reason: "Choose a model." },
      },
    ]);
    const { body } = await read();
    expect(body.release.runtimes).toEqual([
      { provider: "codex", model: "gpt-5.5", credential: "ready", sandbox: "ready" },
      {
        provider: "claude-code",
        model: "claude-sonnet-4-6",
        credential: "profile_unavailable",
        sandbox: "profile_unavailable",
      },
    ]);
  });

  it("returns no release before the first publication", async () => {
    authorize("member");
    mocked.selectCurrentFactoryActivation.mockResolvedValue({ data: null, error: null });
    const { response, body } = await read();
    expect(response.status).toBe(200);
    expect(body).toEqual({ release: null });
    expect(mocked.checkFactoryDefinitionReadiness).not.toHaveBeenCalled();
  });

  it("hides a factory the member cannot see", async () => {
    authorize("member");
    mocked.selectFactory.mockResolvedValue({ data: null, error: null });
    const { response } = await read();
    expect(response.status).toBe(404);
    expect(mocked.checkFactoryDefinitionReadiness).not.toHaveBeenCalled();
  });

  it("refuses a live release that fails verification", async () => {
    authorize("member");
    mocked.readVerifiedFactoryDefinition.mockReturnValue(null);
    const { response } = await read();
    expect(response.status).toBe(422);
    expect(mocked.checkFactoryDefinitionReadiness).not.toHaveBeenCalled();
  });

  it("does not leak backend errors", async () => {
    authorize("member");
    mocked.checkFactoryDefinitionReadiness.mockRejectedValue(new Error("private detail"));
    const { response, body } = await read();
    expect(response.status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("private detail");
  });
});
