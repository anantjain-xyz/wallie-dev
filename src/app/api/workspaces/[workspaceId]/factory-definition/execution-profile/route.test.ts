import { beforeEach, describe, expect, it, vi } from "vitest";

import { factoryEditorExecutionProfileResponseSchema } from "@/lib/factory-definitions/execution-profile-contracts";

const mocked = vi.hoisted(() => ({
  checkFactoryDefinitionReadiness: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  readVerifiedFactoryDefinition: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  selectFactory: vi.fn(),
  selectStoredFactoryDefinition: vi.fn(),
}));

vi.mock("@/lib/factory-definitions/execution-profile-readiness", () => ({
  checkFactoryDefinitionReadiness: mocked.checkFactoryDefinitionReadiness,
}));
vi.mock("@/lib/factory-definitions/storage", () => ({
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
const draftId = "a0000000-0000-4000-8000-000000000004";
const url = `http://localhost/api/workspaces/${workspaceId}/factory-definition/execution-profile?draftId=${draftId}`;
const context = () => ({ params: Promise.resolve({ workspaceId, factoryId }) });

beforeEach(() => vi.resetAllMocks());

describe("GET factory definition execution profile", () => {
  it("stays manager-only", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      error: "Workspace admin access is required for this action.",
      status: 403,
    });
    const response = await GET(new Request(url), context());
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId, {
      requireManager: true,
    });
    expect(response.status).toBe(403);
    expect(mocked.checkFactoryDefinitionReadiness).not.toHaveBeenCalled();
  });

  it("checks the viewing manager's own credential and returns readiness codes", async () => {
    const rls = { from: vi.fn() };
    const admin = { rpc: vi.fn() };
    const definition = { repositoryId: "repository" };
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: true,
      context: { currentMember: { id: memberId }, supabase: rls, workspace: { id: workspaceId } },
    });
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.selectFactory.mockResolvedValue({ data: { id: factoryId }, error: null });
    mocked.selectStoredFactoryDefinition.mockResolvedValue({
      data: { id: draftId, definition_json: {}, canonical_digest: "digest" },
      error: null,
    });
    mocked.readVerifiedFactoryDefinition.mockReturnValue(definition);
    mocked.checkFactoryDefinitionReadiness.mockResolvedValue({
      profile: {
        provider: "codex",
        model: "gpt-5.5",
        effort: "high",
        sandboxProvider: "e2b",
        credentialAuthority: { kind: "human", memberId },
        unavailableReason: null,
      },
      readiness: {
        status: "checked",
        credential: { status: "ready" },
        sandbox: { status: "unavailable", reason: "Run a check.", code: "check_stale" },
      },
      stageRuntimes: [],
    });

    const response = await GET(new Request(url), context());
    const body = await response.json();

    expect(mocked.checkFactoryDefinitionReadiness).toHaveBeenCalledWith({
      admin,
      definition,
      digest: "digest",
      factoryId,
      viewerMemberId: memberId,
      workspaceId,
    });
    expect(response.status).toBe(200);
    expect(factoryEditorExecutionProfileResponseSchema.parse(body)).toEqual(body);
    expect(body.readiness.sandbox).toEqual({
      status: "unavailable",
      reason: "Run a check.",
      code: "check_stale",
    });
    expect(body).not.toHaveProperty("stageRuntimes");
  });
});
