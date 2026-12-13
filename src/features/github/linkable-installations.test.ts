import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ calls: [] as unknown[][], result: vi.fn(), server: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocked.server }));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => {
    throw new Error("linkable installations must read through the user's RLS client");
  },
}));

import { loadLinkableGitHubInstallations } from "./linkable-installations";

const workspaceId = "22222222-2222-4222-8222-222222222222";

function rlsClient() {
  const builder: Record<string, (...args: unknown[]) => unknown> = {};
  for (const method of ["from", "select", "neq", "eq", "order"]) {
    builder[method] = (...args: unknown[]) => {
      mocked.calls.push([method, ...args]);
      return builder;
    };
  }
  builder.limit = (...args: unknown[]) => {
    mocked.calls.push(["limit", ...args]);
    return mocked.result();
  };
  return builder;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocked.calls = [];
  mocked.server.mockImplementation(async () => rlsClient());
});

describe("loadLinkableGitHubInstallations", () => {
  it("lists unsuspended installations from the user's other workspaces, one entry each", async () => {
    mocked.result.mockResolvedValue({
      data: [
        {
          installation_id: 71,
          target_name: "acme",
          target_type: "Organization",
          workspace: { name: "Prod" },
        },
        {
          installation_id: 71,
          target_name: "acme",
          target_type: "Organization",
          workspace: { name: "Staging" },
        },
        {
          installation_id: 71,
          target_name: "acme",
          target_type: "Organization",
          workspace: { name: "Prod" },
        },
        { installation_id: 88, target_name: "riley", target_type: "User", workspace: null },
      ],
      error: null,
    });

    await expect(loadLinkableGitHubInstallations(workspaceId)).resolves.toEqual([
      {
        installationId: 71,
        targetName: "acme",
        targetType: "Organization",
        workspaceNames: ["Prod", "Staging"],
      },
      { installationId: 88, targetName: "riley", targetType: "User", workspaceNames: [] },
    ]);
    expect(mocked.server).toHaveBeenCalledOnce();
    expect(mocked.calls).toEqual([
      ["from", "github_installations"],
      ["select", "installation_id, target_name, target_type, workspace:workspaces(name)"],
      ["neq", "workspace_id", workspaceId],
      ["eq", "suspended", false],
      ["order", "target_name", { ascending: true }],
      ["limit", 100],
    ]);
  });

  it("surfaces a read error instead of offering nothing silently", async () => {
    const error = new Error("permission denied");
    mocked.result.mockResolvedValue({ data: null, error });

    await expect(loadLinkableGitHubInstallations(workspaceId)).rejects.toBe(error);
  });
});
