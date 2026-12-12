import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resolveGovernanceFactorySelection,
  type FactorySelectionOption,
} from "@/features/factories/factory-selection";
import type { FactoryManagementMember } from "@/features/settings/workspace-factory-management";

import { FactoryDetailsSection, FactoryMembersSection } from "./factory-people";

const mocks = vi.hoisted(() => ({
  details: vi.fn((props: { factory: { name: string }; workspaceSlug: string }) => (
    <p>
      Details island for {props.factory.name} in {props.workspaceSlug}
    </p>
  )),
  loadMembers: vi.fn(),
  members: vi.fn((props: { members: { label: string }[] }) => (
    <p>Members island: {props.members.map(({ label }) => label).join(", ")}</p>
  )),
}));

vi.mock("@/features/settings/islands/factory-management-island", () => ({
  FactoryDetailsIsland: mocks.details,
  FactoryMembersIsland: mocks.members,
}));
vi.mock("@/features/settings/workspace-factory-management", () => ({
  loadFactoryManagementMembers: mocks.loadMembers,
}));
vi.mock("@/features/settings/workspace-settings-load-error", () => ({
  WorkspaceSettingsLoadError: ({ label }: { label: string }) => (
    <p role="alert">Could not load {label}.</p>
  ),
}));

const factory: FactorySelectionOption = {
  canManage: true,
  id: "11111111-1111-4111-8111-111111111111",
  isDefault: false,
  name: "Payments",
  slug: "payments",
  status: "active",
};
const roster: FactoryManagementMember[] = [
  { factoryRole: "manager", id: "member-1", label: "Riley Park", workspaceRole: "member" },
  { factoryRole: null, id: "member-2", label: "Sam Lee", workspaceRole: "member" },
];

function scopeFor(shown: FactorySelectionOption) {
  return {
    factory: shown,
    supabase: {} as never,
    workspaceId: "workspace-1",
    workspaceSlug: "acme",
  };
}

async function html(node: ReactNode) {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  // Drop the separators React puts between adjacent text nodes.
  return (await new Response(stream).text()).replaceAll("<!-- -->", "");
}

async function renderAccessPeople(shown: FactorySelectionOption) {
  const scope = scopeFor(shown);
  return html(
    <>
      <FactoryMembersSection scope={scope} />
      <FactoryDetailsSection scope={scope} />
    </>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadMembers.mockResolvedValue(roster);
});

describe("Access page people sections", () => {
  // Owners and admins are operators on every factory; a factory manager manages this one. Both
  // reach the Access page with a manageable factory and get the same editors.
  it.each([
    ["a workspace operator", { ...factory }],
    ["a factory manager", { ...factory }],
  ])("gives %s the members and details editors for the scoped factory", async (_role, shown) => {
    const page = await renderAccessPeople(shown);

    expect(page).toContain('id="factory-members"');
    expect(page).toContain("Members island: Riley Park, Sam Lee");
    expect(page).toContain('id="factory-details"');
    expect(page).toContain("Details island for Payments in acme");
    expect(mocks.loadMembers).toHaveBeenCalledWith({}, "workspace-1", factory.id);
    expect(mocks.members.mock.lastCall?.[0]).toMatchObject({
      factory: shown,
      workspaceId: "workspace-1",
    });
  });

  it("never renders an editor or reads the roster for a plain factory member", async () => {
    const page = await renderAccessPeople({ ...factory, canManage: false });

    expect(page).toContain("Factory members unavailable.");
    expect(page).toContain("Factory details unavailable.");
    expect(mocks.loadMembers).not.toHaveBeenCalled();
    expect(mocks.members).not.toHaveBeenCalled();
    expect(mocks.details).not.toHaveBeenCalled();
  });

  it("does not edit an archived factory here", async () => {
    const page = await renderAccessPeople({ ...factory, status: "archived" });

    expect(page).toContain("Factory members unavailable.");
    expect(mocks.details).not.toHaveBeenCalled();
  });

  it("shows a retryable error instead of an incomplete roster", async () => {
    mocks.loadMembers.mockResolvedValue(null);
    const page = await renderAccessPeople(factory);

    expect(page).toContain("Could not load factory members.");
    expect(mocks.members).not.toHaveBeenCalled();
    expect(page).toContain("Details island for Payments in acme");
  });
});

describe("Access page factory gate", () => {
  it("resolves only factories the viewer manages", () => {
    // Operator or factory manager: the factory is manageable.
    expect(resolveGovernanceFactorySelection([factory], factory.id)).toEqual({
      factory,
      kind: "factory",
    });
    // Plain member: the factory is visible but not manageable.
    expect(
      resolveGovernanceFactorySelection([{ ...factory, canManage: false }], factory.id),
    ).toEqual({ kind: "unavailable" });
    // Not a member: the factory is not visible at all.
    expect(resolveGovernanceFactorySelection([], factory.id)).toEqual({ kind: "unavailable" });
  });
});
