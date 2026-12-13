import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  calls: [] as unknown[][],
  choices: vi.fn(),
  cookie: vi.fn(),
  result: vi.fn(),
  server: vi.fn(),
  user: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocked.server }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocked.user }));
vi.mock("@/features/github/state", () => ({
  githubInstallCookieName: "wallie-github-install",
  loadGitHubChooseFlowChoices: mocked.choices,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      expect(name).toBe("wallie-github-install");
      const value = mocked.cookie();
      return value === undefined ? undefined : { name, value };
    },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => {
    throw new Error("linkable installations must read through the user's RLS client");
  },
}));

import {
  loadLinkableGitHubInstallations,
  loadPendingGitHubInstallationChoices,
  mergeLinkableGitHubInstallations,
} from "./linkable-installations";

const workspaceId = "22222222-2222-4222-8222-222222222222";

type Row = {
  installation_id: number;
  target_name: string;
  target_type: string;
  workspace: { name: string } | null;
};

function rlsClient() {
  const builder: Record<string, (...args: unknown[]) => unknown> = {};
  for (const method of ["from", "select", "neq", "eq", "order"]) {
    builder[method] = (...args: unknown[]) => {
      mocked.calls.push([method, ...args]);
      return builder;
    };
  }
  builder.range = (...args: unknown[]) => {
    mocked.calls.push(["range", ...args]);
    return mocked.result(...args);
  };
  return builder;
}

/** Serves `rows` a page at a time, the way PostgREST answers `.range(from, to)`. */
function serve(rows: Row[]) {
  mocked.result.mockImplementation(async (from: number, to: number) => ({
    data: rows.slice(from, to + 1),
    error: null,
  }));
}

function row(
  installationId: number,
  workspaceName: string | null,
  targetName = `org-${installationId}`,
) {
  return {
    installation_id: installationId,
    target_name: targetName,
    target_type: "Organization",
    workspace: workspaceName === null ? null : { name: workspaceName },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocked.calls = [];
  mocked.server.mockImplementation(async () => rlsClient());
});

describe("loadLinkableGitHubInstallations", () => {
  it("lists unsuspended installations from the user's other workspaces, one entry each", async () => {
    serve([
      row(71, "Prod", "acme"),
      row(71, "Staging", "acme"),
      row(71, "Prod", "acme"),
      { installation_id: 88, target_name: "Riley", target_type: "User", workspace: null },
      row(90, "Beta", "beta"),
    ]);

    await expect(loadLinkableGitHubInstallations(workspaceId)).resolves.toEqual([
      {
        installationId: 71,
        targetName: "acme",
        targetType: "Organization",
        workspaceNames: ["Prod", "Staging"],
      },
      {
        installationId: 90,
        targetName: "beta",
        targetType: "Organization",
        workspaceNames: ["Beta"],
      },
      { installationId: 88, targetName: "Riley", targetType: "User", workspaceNames: [] },
    ]);
    expect(mocked.server).toHaveBeenCalledOnce();
    expect(mocked.calls).toEqual([
      ["from", "github_installations"],
      ["select", "installation_id, target_name, target_type, workspace:workspaces(name)"],
      ["neq", "workspace_id", workspaceId],
      ["eq", "suspended", false],
      ["order", "installation_id", { ascending: true }],
      ["order", "workspace_id", { ascending: true }],
      ["range", 0, 99],
    ]);
  });

  it("offers 100 distinct installations even when shared ones fill the first page", async () => {
    // Installation 1 is linked to 150 of the user's workspaces; 120 more follow.
    const shared = Array.from({ length: 150 }, (_, index) => row(1, `Workspace ${index}`));
    const others = Array.from({ length: 120 }, (_, index) => row(index + 2, `Solo ${index}`));
    serve([...shared, ...others]);

    const linkable = await loadLinkableGitHubInstallations(workspaceId);

    expect(linkable).toHaveLength(100);
    expect(new Set(linkable.map((item) => item.installationId)).size).toBe(100);
    expect(linkable.find((item) => item.installationId === 1)?.workspaceNames).toHaveLength(150);
    // The 100 lowest installation ids, each complete, and nothing past them.
    expect(Math.max(...linkable.map((item) => item.installationId))).toBe(100);
    expect(mocked.calls.filter(([method]) => method === "range")).toEqual([
      ["range", 0, 99],
      ["range", 100, 199],
      ["range", 200, 299],
    ]);
  });

  it("stops at the last short page", async () => {
    serve(Array.from({ length: 100 }, (_, index) => row(index + 1, "A")));

    await expect(loadLinkableGitHubInstallations(workspaceId)).resolves.toHaveLength(100);
    expect(mocked.calls.filter(([method]) => method === "range")).toEqual([
      ["range", 0, 99],
      ["range", 100, 199],
    ]);
  });

  it("bounds the scan when one installation spans more workspaces than it reads", async () => {
    serve(Array.from({ length: 5000 }, (_, index) => row(1, `Workspace ${index}`)));

    const linkable = await loadLinkableGitHubInstallations(workspaceId);

    expect(linkable).toHaveLength(1);
    expect(mocked.calls.filter(([method]) => method === "range")).toHaveLength(20);
  });

  it("surfaces a read error instead of offering nothing silently", async () => {
    const error = new Error("permission denied");
    mocked.result.mockResolvedValue({ data: null, error });

    await expect(loadLinkableGitHubInstallations(workspaceId)).rejects.toBe(error);
  });
});

describe("loadPendingGitHubInstallationChoices", () => {
  it("reads the choose flow this browser's cookie names, for the signed-in user", async () => {
    mocked.user.mockResolvedValue({ id: "user-a" });
    mocked.cookie.mockReturnValue("s".repeat(43));
    mocked.choices.mockResolvedValue([
      { installationId: 71, targetName: "acme", targetType: "Organization" },
    ]);

    await expect(loadPendingGitHubInstallationChoices(workspaceId)).resolves.toEqual([
      { installationId: 71, targetName: "acme", targetType: "Organization", workspaceNames: [] },
    ]);
    expect(mocked.choices).toHaveBeenCalledExactlyOnceWith("s".repeat(43), "user-a", workspaceId);
  });

  it("passes no state for a browser without the cookie", async () => {
    mocked.user.mockResolvedValue({ id: "user-a" });
    mocked.cookie.mockReturnValue(undefined);
    mocked.choices.mockResolvedValue([]);

    await expect(loadPendingGitHubInstallationChoices(workspaceId)).resolves.toEqual([]);
    expect(mocked.choices).toHaveBeenCalledExactlyOnceWith(undefined, "user-a", workspaceId);
  });

  it("offers nothing without a signed-in user", async () => {
    mocked.user.mockResolvedValue(null);
    await expect(loadPendingGitHubInstallationChoices(workspaceId)).resolves.toEqual([]);
    expect(mocked.choices).not.toHaveBeenCalled();
  });
});

describe("mergeLinkableGitHubInstallations", () => {
  it("lists each installation once, keeping the entry that names its workspaces", () => {
    expect(
      mergeLinkableGitHubInstallations(
        [
          {
            installationId: 71,
            targetName: "acme",
            targetType: "Organization",
            workspaceNames: [],
          },
          { installationId: 9, targetName: "zeta", targetType: "User", workspaceNames: [] },
        ],
        [
          {
            installationId: 71,
            targetName: "acme",
            targetType: "Organization",
            workspaceNames: ["Prod"],
          },
          { installationId: 5, targetName: "beta", targetType: "User", workspaceNames: ["B"] },
        ],
      ),
    ).toEqual([
      {
        installationId: 71,
        targetName: "acme",
        targetType: "Organization",
        workspaceNames: ["Prod"],
      },
      { installationId: 5, targetName: "beta", targetType: "User", workspaceNames: ["B"] },
      { installationId: 9, targetName: "zeta", targetType: "User", workspaceNames: [] },
    ]);
  });
});
