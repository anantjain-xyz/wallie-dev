// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { AccessFormSection } from "./access-section";
import { GovernanceEventSubscriptions } from "./governance-event-subscriptions";
import { MachineTokensBlocked, MachineTokensSection } from "./governance-machine-tokens";

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const id = (suffix: number) => `60900000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const asOf = Date.parse("2026-12-01T12:00:00Z");

afterEach(() => {
  cleanup();
  window.location.hash = "";
  vi.unstubAllGlobals();
});

it("opens the form inside the section's sheet and swaps the action for Cancel", async () => {
  render(
    <AccessFormSection
      actionLabel="Approve grant"
      form={<p>Grant form</p>}
      formId="approve-grant"
      id="execution-grants"
      primary
      title="Execution grants"
    >
      <p>Rows</p>
    </AccessFormSection>,
  );
  const section = screen.getByRole("region", { name: "Execution grants" });
  const action = within(section).getByRole("button", { name: "Approve grant" });
  expect(action).toHaveClass("ui-button-primary");
  expect(action).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("Grant form")).not.toBeVisible();
  await userEvent.click(action);
  expect(screen.getByText("Grant form")).toBeVisible();
  const cancel = within(section).getByRole("button", { name: "Cancel" });
  expect(cancel).not.toHaveClass("ui-button-primary");
  expect(document.getElementById("approve-grant")).toHaveFocus();
  // The form and the list share one sheet.
  expect(document.getElementById("approve-grant")?.parentElement).toContainElement(
    screen.getByText("Rows"),
  );
});

it("opens the form when the page is reached through its anchor", () => {
  window.location.hash = "#approve-grant";
  render(
    <AccessFormSection
      actionLabel="Approve grant"
      form={<p>Grant form</p>}
      formId="approve-grant"
      id="service-principal"
      title="Details"
    />,
  );
  expect(screen.getByText("Grant form")).toBeVisible();
});

const token = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: id(n),
  name: `Token ${n}`,
  scopes: ["sessions:read" as const],
  created_at: "2026-11-20T10:00:00Z",
  expires_at: null,
  revoked_at: null,
  last_used_at: null,
  last_used_scope: null,
  execution_grant_id: id(30),
  execution_grant_version: 2,
  ...overrides,
});
const grant = {
  id: id(30),
  version: 2,
  command_scopes: ["sessions:read" as const],
  expires_at: "2027-03-01T00:00:00Z",
  revoked_at: null,
  label: "Release runner · acme/core-app",
};

it("lists the factory's tokens with their grant and collapses revoked ones", () => {
  render(
    <OverlayProvider>
      <MachineTokensSection
        asOf={asOf}
        blocked={<MachineTokensBlocked />}
        collapseHistory
        factoryActive
        factoryId={id(1)}
        grants={[{ ...grant, href: "/grant" }]}
        issuableGrants={[grant]}
        paged={false}
        showGrant
        tokens={[token(60), token(61, { revoked_at: "2026-11-27T10:00:00Z" })]}
        workspaceId={id(2)}
      />
    </OverlayProvider>,
  );
  const list = screen.getByRole("list", { name: "Machine tokens" });
  expect(
    within(list).getAllByRole("link", { name: "Release runner · acme/core-app" })[0],
  ).toBeVisible();
  expect(within(list).getByText("Token 60")).toBeVisible();
  expect(within(list).getByText("1 revoked or expired token")).toBeVisible();
  expect(within(list).getByText("Token 61")).not.toBeVisible();
  expect(screen.getByRole("button", { name: "New machine token" })).not.toHaveClass(
    "ui-button-primary",
  );
  expect(screen.queryByText(/Needs an approved grant/)).not.toBeInTheDocument();
});

it("says what tokens need and links to grants when no grant can issue them", () => {
  render(
    <MachineTokensSection
      asOf={asOf}
      blocked={<MachineTokensBlocked />}
      factoryActive
      factoryId={id(1)}
      grants={[]}
      issuableGrants={[{ ...grant, command_scopes: [] }]}
      paged={false}
      showGrant
      tokens={[]}
      workspaceId={id(2)}
    />,
  );
  expect(screen.getByRole("link", { name: "Go to Execution grants" })).toHaveAttribute(
    "href",
    "#execution-grants",
  );
  expect(screen.queryByRole("button", { name: "New machine token" })).not.toBeInTheDocument();
  expect(screen.queryByText("No machine tokens yet.")).not.toBeInTheDocument();
});

it("blocks subscriptions until a credential can read sessions and links to tokens", () => {
  render(
    <GovernanceEventSubscriptions
      data={{ authorizations: [], subscriptions: [] }}
      endpoint="/mock-subscriptions"
    />,
  );
  expect(screen.getByRole("link", { name: "Go to Machine tokens" })).toHaveAttribute(
    "href",
    "#machine-tokens",
  );
  expect(screen.queryByRole("button", { name: "Add subscription" })).not.toBeInTheDocument();
});

it("shows a new signing secret once with Copy and Done, then returns to the form", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ signingSecret: "synthetic-secret-not-a-credential" })),
  );
  const { container } = render(
    <OverlayProvider>
      <GovernanceEventSubscriptions
        data={{
          authorizations: [
            {
              credential_id: id(60),
              credential_kind: "machine_token",
              credential_name: "Release job",
              service_principal_id: id(20),
              scopeLabel: "Release runner · Grant v2",
            },
          ],
          subscriptions: [],
        }}
        endpoint="/mock-subscriptions"
      />
    </OverlayProvider>,
  );
  fireEvent.click(screen.getByRole("combobox", { name: "Delivery credential" }));
  fireEvent.click(await screen.findByRole("option", { name: /^Release job ·/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
    target: { value: "Receiver" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Public HTTPS endpoint" }), {
    target: { value: "https://receiver.example.test" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Review approved" }));
  fireEvent.submit(container.querySelector("form")!);
  const region = await screen.findByRole("region", { name: "Signing secret" });
  expect(within(region).getByRole("button", { name: "Copy secret" })).toHaveFocus();
  expect(within(region).getByText(/Wallie-Verification/)).toBeVisible();
  await userEvent.click(within(region).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("region", { name: "Signing secret" })).not.toBeInTheDocument();
  expect(screen.queryByText("synthetic-secret-not-a-credential")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
});
