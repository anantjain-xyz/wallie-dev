import { beforeEach, expect, it, vi } from "vitest";

import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import { FactoryPoliciesView } from "@/features/factory-policies/factory-policies-view";

import PoliciesPage from "./page";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  isOperator: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  options: vi.fn(),
  selectFactory: vi.fn(),
}));

// The scope wrapper is covered by its own tests; render the page body directly.
vi.mock("@/components/app-shell/workspace-factory-page.server", () => ({
  scopeFactoryIndex: (page: unknown) => page,
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: mocks.isOperator,
  loadAuthenticatedWorkspaceContext: mocks.context,
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadActiveWorkspaceFactoryOptions: mocks.options,
}));
vi.mock("@/lib/factory-definitions/storage", () => ({ selectFactory: mocks.selectFactory }));

const factoryId = "63700000-0000-4000-8000-000000000002";
const supabase = {};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isOperator.mockReturnValue(true);
  mocks.context.mockResolvedValue({
    currentMember: { kind: "human", role: "owner", is_active: true },
    supabase,
    workspace: { id: "workspace", slug: "example" },
  });
  mocks.options.mockResolvedValue([
    { id: factoryId, name: "Mobile", isDefault: false, status: "active" },
  ]);
  mocks.selectFactory.mockResolvedValue({
    data: { id: factoryId, name: "Mobile", is_default: false },
    error: null,
  });
});

function open(factory?: string) {
  return PoliciesPage({
    params: Promise.resolve({ workspaceSlug: "example" }),
    searchParams: Promise.resolve(factory ? { factory } : {}),
  });
}

it("renders the policies, including run retention, for the factory in ?factory=", async () => {
  const page = await open(factoryId.toUpperCase());
  expect(mocks.selectFactory).toHaveBeenCalledExactlyOnceWith(supabase, "workspace", factoryId);
  expect(page.type).toBe(FactoryPoliciesView);
  expect(page.props).toMatchObject({
    factoryId,
    factoryName: "Mobile",
    workspaceId: "workspace",
    workspaceSlug: "example",
  });
});

it("is not found for members who are not workspace owners or admins", async () => {
  mocks.isOperator.mockReturnValue(false);
  await expect(open(factoryId)).rejects.toThrow("NEXT_NOT_FOUND");
  expect(mocks.selectFactory).not.toHaveBeenCalled();
});

it("explains an unavailable factory instead of rendering any policy section", async () => {
  mocks.selectFactory.mockResolvedValue({ data: null, error: null });
  const page = await open(factoryId);
  expect(page.type).toBe(FactoryUnavailable);
});
