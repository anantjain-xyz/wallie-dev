// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { AccessFormSection } from "./access-section";
import { OneTimeSecret } from "./one-time-secret";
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

it("keeps the form closed after Cancel when a refresh passes a new form element", async () => {
  window.location.hash = "#approve-grant";
  const section = (label: string) => (
    <AccessFormSection
      actionLabel="Approve grant"
      form={<p>{label}</p>}
      formId="approve-grant"
      id="execution-grants"
      title="Execution grants"
    />
  );
  const { rerender } = render(section("Grant form"));
  expect(screen.getByText("Grant form")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  rerender(section("Refreshed grant form"));
  expect(screen.getByText("Refreshed grant form")).not.toBeVisible();
  expect(screen.getByRole("button", { name: "Approve grant" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

it("keeps Done unavailable until a pending copy settles", async () => {
  let fail: (error: Error) => void = () => undefined;
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    },
  });
  const onDone = vi.fn();
  render(
    <OneTimeSecret
      copiedText="Copied."
      copyFailedText="Select the value and copy it manually."
      copyLabel="Copy value"
      label="Secret"
      onDone={onDone}
      sentence="Copy this value now."
      value="synthetic-value-not-a-credential"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy value" }));
  expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  await act(async () => fail(new Error("denied")));
  expect(screen.getByText("Select the value and copy it manually.")).toBeVisible();
  expect(screen.getByText("synthetic-value-not-a-credential")).toBeVisible();
  expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
});

it("keeps Done unavailable until every pending copy settles", async () => {
  const settle: (() => void)[] = [];
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: () => new Promise<void>((resolve) => settle.push(resolve)),
    },
  });
  render(
    <OneTimeSecret
      copiedText="Copied."
      copyFailedText="Select the value and copy it manually."
      copyLabel="Copy value"
      label="Secret"
      onDone={vi.fn()}
      sentence="Copy this value now."
      value="synthetic-value-not-a-credential"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy value" }));
  fireEvent.click(screen.getByRole("button", { name: "Copy value" }));
  await act(async () => settle[0]?.());
  expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  await act(async () => settle[1]?.());
  expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
});

it("says a value was copied only while that value is the one shown", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.resolve() } });
  const secret = (value: string) => (
    <OneTimeSecret
      copiedText="Copied."
      copyFailedText="Select the value and copy it manually."
      copyLabel="Copy value"
      label="Secret"
      onDone={vi.fn()}
      sentence="Copy this value now."
      value={value}
    />
  );
  const { rerender } = render(secret("synthetic-first-value"));
  fireEvent.click(screen.getByRole("button", { name: "Copy value" }));
  expect(await screen.findByText("Copied.")).toBeVisible();

  // The holder swaps in another value, as the token panel does on a factory switch.
  rerender(secret("synthetic-second-value"));
  expect(screen.getByText("synthetic-second-value")).toBeVisible();
  expect(screen.queryByText("Copied.")).toBeNull();

  rerender(secret("synthetic-first-value"));
  expect(screen.getByText("Copied.")).toBeVisible();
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
  expect(within(list).getByText("1 inactive token")).toBeVisible();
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

function tokenSection(factoryId: string, issuableGrants: (typeof grant)[] = [grant]) {
  return (
    <OverlayProvider>
      <MachineTokensSection
        asOf={asOf}
        blocked={<MachineTokensBlocked />}
        collapseHistory
        factoryActive
        factoryId={factoryId}
        grants={[grant]}
        issuableGrants={issuableGrants}
        paged={false}
        showGrant
        tokens={[]}
        workspaceId={id(2)}
      />
    </OverlayProvider>
  );
}

async function submitToken() {
  fireEvent.click(screen.getByRole("combobox", { name: "Execution grant" }));
  fireEvent.click(await screen.findByRole("option", { name: /^Release runner/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Token name" }), {
    target: { value: "Release job" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Read sessions" }));
  fireEvent.click(screen.getByRole("button", { name: "Create machine token" }));
}

it("keeps a new machine token on screen until Done when no grant can issue another", async () => {
  const value = "synthetic-token-not-a-credential";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ credential: value })),
  );
  const { rerender } = render(tokenSection(id(1)));
  fireEvent.click(screen.getByRole("button", { name: "New machine token" }));
  await submitToken();
  const region = await screen.findByRole("region", { name: "Machine token" });
  expect(within(region).getByText(value)).toBeVisible();
  // The refresh after creating finds no grant that can issue tokens.
  rerender(tokenSection(id(1), []));
  expect(screen.getByText(value)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create machine token" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByText(value)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Execution grants" })).toBeVisible();
});

it("shows a new machine token only on the factory it was created for", async () => {
  const value = "synthetic-token-not-a-credential";
  let respond: (response: Response) => void = () => undefined;
  const fetch = vi.fn<(url: string) => Promise<Response>>(
    () =>
      new Promise<Response>((resolve) => {
        respond = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(tokenSection(id(1)));
  fireEvent.click(screen.getByRole("button", { name: "New machine token" }));
  await submitToken();
  expect(fetch.mock.calls[0]?.[0]).toContain(`/factories/${id(1)}/`);
  // The manager switches factories before the request for the first one completes.
  rerender(tokenSection(id(3)));
  await act(async () => respond(Response.json({ credential: value })));
  expect(screen.queryByText(value)).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Machine token" })).not.toBeInTheDocument();
  rerender(tokenSection(id(1)));
  expect(screen.getByText(value)).toBeVisible();
});

it("keeps a token that arrived late when another factory gets a new token", async () => {
  const first = "synthetic-first-token-not-a-credential";
  const second = "synthetic-second-token-not-a-credential";
  const respond: ((response: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>((resolve) => respond.push(resolve))),
  );
  const { rerender } = render(tokenSection(id(1)));
  fireEvent.click(screen.getByRole("button", { name: "New machine token" }));
  await submitToken();
  // The first factory's token arrives after the switch, and is not shown here.
  rerender(tokenSection(id(3)));
  await act(async () => respond[0]?.(Response.json({ credential: first })));
  await submitToken();
  await act(async () => respond[1]?.(Response.json({ credential: second })));
  expect(screen.getByText(second)).toBeVisible();
  expect(screen.queryByText(first)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Done" }));
  rerender(tokenSection(id(1)));
  expect(screen.getByText(first)).toBeVisible();
  expect(screen.queryByText(second)).not.toBeInTheDocument();
});

const authorization = {
  credential_id: id(60),
  credential_kind: "machine_token" as const,
  credential_name: "Release job",
  service_principal_id: id(20),
  scopeLabel: "Release runner · Grant v2",
};

it("shows a signing secret that arrives after Cancel and keeps it when nothing can create another", async () => {
  const value = "synthetic-secret-not-a-credential";
  let respond: (response: Response) => void = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    ),
  );
  const subscriptions = (authorizations: (typeof authorization)[]) => (
    <OverlayProvider>
      <GovernanceEventSubscriptions
        data={{ authorizations, subscriptions: [] }}
        endpoint="/mock-subscriptions"
      />
    </OverlayProvider>
  );
  const { container, rerender } = render(subscriptions([authorization]));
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
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => respond(Response.json({ signingSecret: value })));
  const region = screen.getByRole("region", { name: "Signing secret" });
  expect(within(region).getByText(value)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  // The refresh after creating finds no credential that can create another subscription.
  rerender(subscriptions([]));
  expect(screen.getByText(value)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByText(value)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Machine tokens" })).toBeVisible();
});
