import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  from: vi.fn(),
  range: vi.fn(),
  eq: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: mocks.from }),
}));
vi.mock("@/features/workspaces/authenticated-context", async (load) => ({
  ...(await load<typeof import("@/features/workspaces/authenticated-context")>()),
  loadAuthenticatedWorkspaceContext: mocks.context,
}));

import { loadWorkspaceFactoryOptions } from "./factory-options-data";

type Member = { id: string; is_active: boolean; kind: "human" | "system"; role: string };

const member: Member = { id: "me", is_active: true, kind: "human", role: "member" };
const factory = (managerIds: string[]) => ({
  factory_members: managerIds.map((member_id) => ({ member_id })),
  id: "factory",
  is_default: true,
  name: "Factory",
  slug: "factory",
  status: "active",
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetAllMocks();
  const query = {
    eq: mocks.eq,
    is: () => query,
    order: () => query,
    range: mocks.range,
    select: () => query,
  };
  mocks.eq.mockReturnValue(query);
  mocks.from.mockReturnValue(query);
  mocks.context.mockResolvedValue({ currentMember: member });
  mocks.range.mockResolvedValue({ data: [{ factories: [factory([])] }], error: null });
});

describe("workspace factory options", () => {
  it("reads the workspace's factories while the workspace check is still pending", async () => {
    let decide!: (context: { currentMember: Member }) => void;
    mocks.context.mockReturnValue(new Promise((resolve) => (decide = resolve)));

    const options = loadWorkspaceFactoryOptions("acme");
    await settle();

    expect(mocks.context).toHaveBeenCalledExactlyOnceWith("acme");
    expect(mocks.range).toHaveBeenCalledExactlyOnceWith(0, 249, { referencedTable: "factories" });
    expect(mocks.eq).toHaveBeenCalledWith("slug", "acme");
    decide({ currentMember: member });
    await expect(options).resolves.toHaveLength(1);
  });

  it.each([
    ["the member manages the factory", member, ["other", "me"], true],
    ["only somebody else manages it", member, ["other"], false],
    ["nobody manages it", member, [], false],
    ["the managing member is inactive", { ...member, is_active: false }, ["me"], false],
    ["the managing member is a system member", { ...member, kind: "system" }, ["me"], false],
    ["the member is an admin", { ...member, role: "admin" }, ["other"], true],
    ["the admin is inactive", { ...member, role: "admin", is_active: false }, ["other"], false],
  ] as const)("answers canManage when %s", async (_case, currentMember, managers, canManage) => {
    mocks.context.mockResolvedValue({ currentMember });
    mocks.range.mockResolvedValue({ data: [{ factories: [factory([...managers])] }], error: null });

    await expect(loadWorkspaceFactoryOptions("acme")).resolves.toMatchObject([{ canManage }]);
  });

  it.each(["redirect:/login", "not-found"])(
    "keeps the %s outcome when the factories read fails first",
    async (outcome) => {
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      try {
        let refuse!: (error: Error) => void;
        mocks.context.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
        mocks.range.mockResolvedValue({ data: null, error: new Error("permission denied") });
        const settled = vi.fn();

        const options = loadWorkspaceFactoryOptions("acme");
        options.catch(settled);
        await settle();
        await settle();
        expect(mocks.range).toHaveBeenCalledOnce();
        expect(settled).not.toHaveBeenCalled();
        expect(unhandled).not.toHaveBeenCalled();

        refuse(new Error(outcome));
        await expect(options).rejects.toThrow(outcome);
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    },
  );

  it("lists nothing when no visible workspace has the slug", async () => {
    mocks.range.mockResolvedValue({ data: [], error: null });
    await expect(loadWorkspaceFactoryOptions("acme")).resolves.toEqual([]);
  });

  it("reports a failed factories read once the workspace check has passed", async () => {
    mocks.range.mockResolvedValue({ data: null, error: new Error("factories failed") });
    await expect(loadWorkspaceFactoryOptions("acme")).rejects.toThrow("factories failed");
  });
});
