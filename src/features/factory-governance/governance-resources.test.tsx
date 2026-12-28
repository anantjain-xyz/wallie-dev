// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { GovernanceData, GovernanceScope } from "./governance-data";
import { GrantAction, GrantRows, GrantUsedBy, PrincipalRows } from "./governance-resources";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const id = (suffix: number) => `60900000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const asOf = Date.parse("2026-12-01T12:00:00Z");

afterEach(cleanup);

const scope = {
  factory: { id: id(1), name: "Finance", status: "active", isDefault: false, canManage: true },
  isOperator: true,
  workspaceId: id(2),
  workspaceSlug: "example",
} as unknown as GovernanceScope;

const grant = {
  id: id(30),
  service_principal_id: id(20),
  github_repository_id: id(7),
  read_context_repository_ids: [],
  tool_ids: [],
  command_scopes: ["sessions:read"],
  execution_policy_revision_id: id(4),
  budget_payer_member_id: id(3),
  expires_at: "2027-03-01T00:00:00Z",
  version: 3,
  approved_by_member_id: id(3),
  approved_at: "2026-11-01T00:00:00Z",
  revoked_at: null,
  revoked_by_member_id: null,
  revocation_reason: null,
};

function data(overrides: Record<string, unknown> = {}) {
  return {
    asOf,
    authority: null,
    canApprove: true,
    evidence: {
      dependencies: { [grant.id]: { entries: [], readFailed: false } },
      grants: [],
      policies: [],
      principals: [{ id: id(20), name: "Release runner", slug: "release-runner" }],
      repositories: [{ id: id(7), full_name: "acme/core-app", is_archived: false }],
      toolRevisions: [],
    },
    grantList: { entries: [grant], next: null, selected: grant },
    memberOptions: [],
    principalList: {
      entries: [
        {
          id: id(20),
          name: "Release runner",
          slug: "release-runner",
          created_by_member_id: id(3),
          created_at: "2026-11-01T00:00:00Z",
        },
      ],
      next: null,
      selected: null,
    },
    ...overrides,
  } as unknown as GovernanceData;
}

it("keeps Revoke beside the replacement link while a release pins an older grant version", () => {
  render(
    <OverlayProvider>
      <GrantAction
        data={data({
          authority: { activationNumber: 4, grantId: grant.id, grantVersion: 2 },
        })}
        grant={grant as GovernanceData["grantList"]["entries"][number]}
        scope={scope}
      />
    </OverlayProvider>,
  );
  expect(screen.getByRole("link", { name: "Set up a replacement grant" })).toBeVisible();
  expect(screen.getByRole("button", { name: /Revoke/ })).toBeVisible();
});

it("offers only a replacement once a grant is revoked", () => {
  const revoked = { ...grant, revoked_at: "2026-11-30T00:00:00Z" };
  render(
    <OverlayProvider>
      <GrantAction
        data={data()}
        grant={revoked as GovernanceData["grantList"]["entries"][number]}
        scope={scope}
      />
    </OverlayProvider>,
  );
  expect(screen.getByRole("link", { name: "Set up a replacement grant" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Revoke/ })).not.toBeInTheDocument();
});

it.each([
  ["a failed token or OAuth read", { readFailed: true }, false],
  ["unchecked event subscriptions", { readFailed: false }, true],
])("claims no known uses only after every read, not after %s", (_, preview, eventsUnavailable) => {
  const props = {
    grant: grant as GovernanceData["grantList"]["entries"][number],
    scope,
  };
  const unread = data({
    evidence: {
      ...data().evidence,
      dependencies: { [grant.id]: { entries: [], ...preview } },
    },
  });
  const { rerender } = render(
    <GrantUsedBy {...props} data={unread} eventDependenciesUnavailable={eventsUnavailable} />,
  );
  expect(screen.queryByText(/No known uses/)).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Create a machine token" })).not.toBeInTheDocument();
  const { unmount } = render(
    <GrantRows data={unread} eventDependenciesUnavailable={eventsUnavailable} scope={scope} />,
  );
  expect(screen.getByText(/Uses couldn’t be checked/)).toBeVisible();
  unmount();

  rerender(<GrantUsedBy {...props} data={data()} eventDependenciesUnavailable={false} />);
  expect(screen.getByText("No known uses. Service credentials aren’t checked here.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Create a machine token" })).toBeVisible();
});

it("counts a grant's current event subscriptions among its known uses", () => {
  render(
    <GrantRows
      data={data()}
      scope={scope}
      subscriptionUses={(row) => (row.id === grant.id ? ["Event subscription: Receiver"] : [])}
    />,
  );
  const list = screen.getByRole("list", { name: "Execution grants" });
  expect(within(list).getByText(/Known uses: 1 event subscription/)).toBeVisible();
});

it("shows principal grant totals only when every grant is on the page", () => {
  const { rerender } = render(<PrincipalRows data={data()} scope={scope} />);
  expect(screen.getByText("1 approved grant")).toBeVisible();
  rerender(<PrincipalRows data={data()} grantsPaged scope={scope} />);
  expect(screen.queryByText(/approved grant/)).not.toBeInTheDocument();
});
